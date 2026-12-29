"""Made-up transcripts for the trial, with the truth beside each: every word's box, and whether it is a mark."""
import json, re, sys, pymupdf
R = []
def row(y, *cells): R.append((y, cells))
def make(out, name, font="helv", size=10):
    d = pymupdf.open(); p = d.new_page(); truth = []
    f = pymupdf.Font(font)
    for y, cells in R:
        for x, text, *mark in cells:
            p.insert_text((x, y), text, fontname=font, fontsize=size)
            cx = x
            for i, w in enumerate(text.split(" ")):
                wide = f.text_length(w, size)
                if w: truth.append({"s": w, "box": [cx, y - size * .75, cx + f.text_length(w.rstrip(".,:") or w, size), y + size * .05], "mark": bool(mark) and (mark[0] is True or i in mark[0])})
                cx += wide + f.text_length(" ", size)
    d.save(f"{out}/{name}.pdf"); json.dump(truth, open(f"{out}/{name}.json", "w")); R.clear()
def all_(out):
    row(50, (50, "Maple Hollow High School"), (300, "Grade Level: 11")); row(66, (50, "Student: Sam Example"))
    row(95, (50, "Course"), (300, "Grade"), (380, "Credits"), (460, "Year"))
    for i, (c, g) in enumerate([("Algebra 2 Honors", "B+"), ("English 10", "A-"), ("Vitamin C and Health", "A"), ("Physical Education", "P"), ("AP Calculus BC", "91")]):
        row(115 + 16 * i, (50, c), (305, g, True), (385, "1.00"), (460, "2025"))
    row(220, (50, "Cumulative GPA: 3.72", [2]), (250, "Class Rank: 14 of 212", [2])); row(240, (50, "Honor Roll, Fall 2025", [0, 1]))
    make(out, "school")
    row(40, (40, "Fall 2024"), (330, "Spring 2025"))
    row(60, *[(x + dx, t) for x in (40, 330) for dx, t in ((0, "Course"), (60, "Title"), (175, "Cr"), (200, "Grd"), (230, "Pts"))])
    for i, (a, b) in enumerate([(("CS 101", "Programming", "4.0", "A", "16.0"), ("CS 201", "Data Structures", "4.0", "C+", "9.2")), (("PH 1110", "Mechanics", "3.0", "W", "0.0"), ("HU 1400", "Theatre", "3.0", "NR", "0.0"))]):
        row(76 + 14 * i, *[c for x, r in ((40, a), (330, b)) for c in ((x, r[0]), (x + 60, r[1]), (x + 175, r[2]), (x + 202, r[3], True), (x + 230, r[4], True))])
    row(120, (40, "Term GPA 3.44  Dean's List", [2, 4, 5]), (330, "Term GPA 3.38", [2]))
    make(out, "college", "tiro", 8)
    # Layouts no fixed rule was written for: a 1-to-7 scale, marks in words, and marks inside sentences.
    row(50, (50, "Lakeside International School   Diploma Programme")); row(80, (50, "Subject"), (260, "Level"), (330, "Attainment (1-7)"), (450, "Effort"))
    for i, (s, l, a, e) in enumerate([("Physics", "HL", "6", "Excellent"), ("History", "SL", "4", "Fair"), ("Spanish B", "SL", "7", "Excellent"), ("Mathematics AA", "HL", "5", "Good")]):
        row(98 + 16 * i, (50, s), (260, l), (355, a, True), (450, e, True))
    row(180, (50, "Total points: 34 of 45", [2])); make(out, "diploma")
    row(50, (50, "Birch Lane Academy   Report for: Robin Sample   Year 9"))
    row(80, (50, "English (Ms. Lee): Robin earned a B this term, up from a C in the spring.", [6, 12]))
    row(98, (50, "Science (Mr. A. Ode): scored 88 on the final and attended all 42 classes.", [5]))
    row(116, (50, "Art (Ms. Diaz): took part in 3 shows. Mark: Outstanding.", [9]))
    row(134, (50, "Music: moved from Vitamin B choir to the main choir in Room 12."))
    make(out, "narrative")
    # Trimesters on an 11-point scale (11 is an A), with pass/no-pass, no-credit and honours by term.
    row(50, (50, "Granite River Academy   Academic Record")); row(66, (50, "Student: Robin Sample"), (300, "Entered: Prep, Sept 2023"))
    row(92, (50, "2024-2025 Lower"), (290, "Fall"), (350, "Winter"), (420, "Spring"), (490, "Credits"))
    for i, (c, *g) in enumerate([("ENG 210 Lower English", "B+", "A-", "A-"), ("MAT 320 Precalculus", "09", "10", "11"), ("PHY 211 Physics 1", "P", "08", "10"), ("HIS 214 World History", "A", "NC", "B"), ("PED 110 Swimming", "P", "P", "P")]):
        row(110 + 16 * i, (50, c), *[(x, m, True) for x, m in zip((294, 354, 424), g)], (496, "3"))
    row(196, (50, "Term GPA"), (294, "9.33", True), (354, "9.00", True), (424, "9.75", True))
    row(212, (50, "Honors"), (290, "High", True), (350, "High", True), (420, "High", True))
    row(236, (50, "Cumulative GPA (11-point, unweighted): 9.36", [4]))
    row(252, (50, "Class rank is not reported.   Independent project: SRP 400"))
    make(out, "trimester")
def leftovers(d, raw):
    """What a masked copy may not hold anywhere in the file, seen or not: text, fonts, fields, notes, attachments, properties, older versions."""
    found = ["older version"] if raw.count(b"%%EOF") > 1 else []
    for x in range(1, d.xref_length()):
        o = d.xref_object(x, compressed=True)
        for k in ("/Type/Font", "/Annot", "/AcroForm", "/EmbeddedFile", "/Outlines", "/Metadata", "/ActualText", "/StructTreeRoot"):
            if k in o: found.append(f"{x}:{k}")
        if d.xref_is_stream(x) and "/Subtype/Image" not in o and re.search(rb"\bT[jJ]\b", d.xref_stream(x) or b""): found.append(f"{x}:text")
    return found + [k for k, v in (d.metadata or {}).items() if v and k not in ("format", "encryption", "producer", "creationDate", "modDate")]
def score(out, name, masked):
    truth = json.load(open(f"{out}/{name}.json"))
    try: d = pymupdf.open(masked); p = d[0]
    except Exception as e: return {"file": False, "why": str(e)[:200]}
    Z = 4; px = p.get_pixmap(matrix=pymupdf.Matrix(Z, Z), colorspace=pymupdf.csGRAY); ink = px.samples
    left = [(pymupdf.Rect(w[:4]), w[4]) for w in p.get_text("words")]
    def inked(b):
        x0, y0, x1, y1 = [round(v * Z) for v in b]
        v = [ink[y * px.stride + x] for y in range(max(y0, 0), min(y1, px.height)) for x in range(max(x0, 0), min(x1, px.width))]
        return bool(v) and max(v) - min(v) > 60
    def text(t): 
        r = pymupdf.Rect(t["box"]); c = pymupdf.Point((r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2)
        return any(c in b and t["s"].strip(".,:") in w for b, w in left)
    marks = [t for t in truth if t["mark"]]; rest = [t for t in truth if not t["mark"]]
    return {"file": True, "stored_in_file": leftovers(d, open(masked, "rb").read()), "marks": len(marks), "still_visible": [t["s"] for t in marks if inked(t["box"])], "still_in_text": [t["s"] for t in marks if text(t)],
            "wrongly_hidden": [t["s"] for t in rest if not inked(t["box"])]}
if __name__ == "__main__":
    if sys.argv[1] == "make": all_(sys.argv[2])
    else: print(json.dumps(score(*sys.argv[2:5])))
