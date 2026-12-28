// Finds what looks like a grade. Pure code: words with positions in, words to hide out.
const LETTER = /^\(?[A-DF][+\-\u2212\u2013]?\)?[*#]?$/;
const NUM = /^\(?\d{1,3}(\.\d{1,3})?%?\)?[*#]?$/;
const CODE = /^(P|NP|S|U|CR|NC|W|WP|WF|WD|I|IP|IN|INC|AU|E|H|HP|PASS|FAIL|PASSED|FAILED|EX|EXC|SAT|UNSAT|NG)$/i;
const GRADE_HEAD = /^(grades?|grd|gr|marks?|mrk|scores?|final|fin|fnl|avg|average|exam|q[1-4]|s[12]|t[1-3]|mp[1-6]|sem[12]?|qtr[1-4]?|points|pts|qpts?|qp|gpts|gp|gpa|qpa|cgpa|percent(age)?|pct|%|rank|percentile|wgpa|ugpa|y1|yr)$/i;
const OTHER_HEAD = /^(credits?|cr|crs|crd|cred|units?|hours?|hrs?|att(empted|empt|m)?|earned|ern|ehrs|ahrs|course|title|subject|description|code|teacher|instructor|term|year|section|sec|absences?|abs|level|date)$/i;
const SUMMARY = /^(gpa|qpa|cgpa|wgpa|ugpa|rank|percentile|decile|quartile|average|avg)$/i;
const clean = s => s.replace(/[:.,;]+$/, '').replace(/^[:]+/, '');
const isGradeValue = s => LETTER.test(s) || NUM.test(s) || CODE.test(s) || /^\d+\/\d+$/.test(s) || /^\d{1,3}(\.\d+)?(\([A-DF][+-]?\))$/.test(s);
export function toLines(words) {
  const lines = [];
  for (const w of [...words].sort((a, b) => (a.y0 + a.y1) - (b.y0 + b.y1))) {
    const m = (w.y0 + w.y1) / 2, l = lines.find(l => Math.abs(l.m - m) < Math.min(l.h, w.y1 - w.y0) * 0.5);
    if (l) l.words.push(w); else lines.push({ m, h: w.y1 - w.y0, words: [w] });
  }
  lines.forEach(l => l.words.sort((a, b) => a.x0 - b.x0));
  return lines.sort((a, b) => a.m - b.m);
}
export function findGrades(words) {
  const hits = new Set(); let heads = [];
  for (const { words: ws, h } of toLines(words)) {
    const t = ws.map(w => clean(w.s));
    // A heading line has two or more column names and no grade-like values of its own.
    const isHead = i => {
      if (/^grades?$/i.test(t[i]) && /^(level|\d{1,2}|(9|10|11|12)th)$/i.test(t[i + 1] || '')) return false;
      return GRADE_HEAD.test(t[i]);
    };
    const known = t.filter((s, i) => isHead(i) || OTHER_HEAD.test(s)).length;
    const values = t.filter(s => LETTER.test(s) || /^\d+(\.\d+)?%?$/.test(s)).length;
    if (known >= 2 && values <= 1 || known === 1 && ws.length === 1 && isHead(0)) {
      const fresh = ws.map((w, i) => ({ x0: w.x0, x1: w.x1, grade: isHead(i), other: OTHER_HEAD.test(t[i]) })).filter(x => x.grade || x.other);
      heads = heads.filter(o => !fresh.some(f => f.x0 < o.x1 + h && f.x1 > o.x0 - h)).concat(fresh);
      if (values === 0) continue;
    }
    ws.forEach((w, i) => {
      const s = t[i], c = (w.x0 + w.x1) / 2, bare = s.replace(/[()*#]/g, '');
      let best = null, bd = 1.6 * h;
      for (const k of heads) { const d = c < k.x0 ? k.x0 - c : c > k.x1 ? c - k.x1 : 0; if (d < bd) { bd = d; best = k; } }
      if (best && best.grade && isGradeValue(s)) return hits.add(w);
      const inOther = best && best.other && bd === 0;
      // A plus or minus is always a grade; a bare letter is one unless it sits inside a title ("Vitamin C").
      if (LETTER.test(s)) {
        const next = t[i + 1], prev = t[i - 1];
        const gapL = i ? w.x0 - ws[i - 1].x1 : 1e9, gapR = next ? ws[i + 1].x0 - w.x1 : 1e9;
        if (bare.length > 1 || (!inOther && (gapL > h * 0.8 || !next || /^\d/.test(next) || /^\d/.test(prev || '') || (gapR > h * 0.8 && gapL > h * 0.45)))) hits.add(w);
        return;
      }
      if (/%$/.test(s) && NUM.test(s)) return hits.add(w);
      if (!inOther && /^\d{2,3}(\.\d+)?$/.test(bare) && +bare >= 40 && +bare <= 110 && i && w.x0 - ws[i - 1].x1 > h * 0.8) hits.add(w);
    });
    // "Cumulative GPA: 3.72", "Class Rank 14 of 212", "3.72 GPA"
    t.forEach((s, i) => {
      if (!SUMMARY.test(s.replace(/[()]/g, ''))) return;
      let found = false;
      for (let j = i + 1; j < ws.length && j < i + 9; j++) {
        if (/^#?\d+(\.\d+)?(\/\d+(\.\d+)?)?(st|nd|rd|th|%)?$/i.test(t[j]) || LETTER.test(t[j])) { hits.add(ws[j]); found = true; }
        else if (found && !/^(of|out|\/)$/i.test(t[j])) break;
      }
      if (!found && i && /^\d+(\.\d+)?$/.test(t[i - 1])) hits.add(ws[i - 1]);
    });
    const joined = t.join(' ').toLowerCase();
    for (const p of [/dean'?s list/, /honou?r roll/, /(summa|magna)? ?cum laude/, /president'?s list/, /academic (probation|warning)/]) {
      const m = joined.match(p); if (!m || !m[0].trim()) continue;
      let pos = 0; const a = m.index, b = a + m[0].length;
      t.forEach((s, i) => { if (pos < b && pos + s.length > a) hits.add(ws[i]); pos += s.length + 1; });
    }
  }
  return words.filter(w => hits.has(w));
}
