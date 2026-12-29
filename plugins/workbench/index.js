// The workbench: two general Tools. open_skill gives Sir Clawsalot written instructions; run_python runs
// the script he writes, in a pod with no network (clusters/local/workbench.yaml). Nothing here knows
// about any one job: a new skill is a new skills/<name>/SKILL.md, not new code.
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { runPython, skillsIn } from "./bench.js";

const MEDIA = path.join(process.env.OPENCLAW_STATE_DIR || path.join(os.homedir(), ".openclaw"), "media");
const URL_ = process.env.WORKBENCH_URL || "http://workbench.workbench.svc.cluster.local:8080";
const SKILLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "skills");
const reply = (text) => ({ content: [{ type: "text", text }] });

export default definePluginEntry({
  id: "workbench",
  name: "Workbench",
  description: "Written skills, and a sealed place to run Python on a file attached to the chat.",
  register(api) {
    const skills = skillsIn(SKILLS), names = Object.keys(skills);
    if (names.length) api.registerTool({
      name: "open_skill",
      description: `Opens the written instructions for a kind of work. Do this first whenever one fits, then follow them.\n${names.map((n) => `- ${n}: ${skills[n].about}`).join("\n")}`,
      parameters: { type: "object", properties: { name: { type: "string", enum: names } }, required: ["name"], additionalProperties: false },
      async execute(_id, p) { return reply(skillsIn(SKILLS)[p?.name]?.text || `No such skill. There are: ${names.join(", ")}.`); },
    });
    api.registerTool((ctx) => ({
      name: "run_python",
      description: "Your workbench: runs a Python 3 script that you write, and returns what it prints. Use it for real work on a file attached to the chat: reading, changing, counting, converting. The attachment is in in/ and anything you save in out/ can be handed back. Installed: PyMuPDF (import pymupdf), openpyxl, python-docx, Pillow. There is no internet, and a script is stopped after 2 minutes, so never loop over a page's pixels in Python: draw only the small area you want to check. Start with relative paths: the script runs in this chat's own folder. Files there last only for this chat and are wiped after an hour without use; variables don't last between runs. The one lasting place is keep/, a folder that every chat shares: put a paper there only when asked to keep or store it, under a clear name, look there when asked for something kept earlier, and never delete or replace anything in it without being asked. To hand over a kept paper, copy it to out/. Never say something is stored for good unless it is in keep/. Print what you need to see, look before you change anything, and check the result before you say it is done.",
      parameters: { type: "object", properties: {
        code: { type: "string", description: "The whole script." },
        files: { type: "array", items: { type: "string" }, description: "Names of the attachments to put in in/. Leave out for the newest one." },
      }, required: ["code"], additionalProperties: false },
      async execute(_id, p) { return reply(await runPython({ ...(p || {}), session: ctx?.sessionId || ctx?.sessionKey || "main", url: URL_, media: MEDIA })); },
    }));
  },
});
