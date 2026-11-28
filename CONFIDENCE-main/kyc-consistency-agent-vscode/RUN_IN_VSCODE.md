# Running the KYC Agent in VS Code

The project has two features:

1. **Data consistency**: do the applicant's details match the ID document, its MRZ/QR, past
   applications, typing behaviour and context?
2. **Document forensics**: has the card image been edited, retyped or AI-generated?

Both run together in one investigation. This guide gets it running in about 5 minutes.

---

## 0. What you need (one time)

| Tool | Where | Notes |
|---|---|---|
| **Python 3.12** (recommended) | https://www.python.org/downloads/ | During install, tick **"Add python.exe to PATH"**. 3.11 and 3.13 also work. **Avoid 3.15**: some packages (numpy) may not support it yet |
| **VS Code** | https://code.visualstudio.com/ | |
| **Python extension** | VS Code → Extensions (Ctrl+Shift+X) → search **Python** (by Microsoft) → Install | VS Code also suggests it when you open the folder |

---

## 1. Open the project

1. Unzip `kyc-consistency-agent.zip` into a folder, e.g. `C:\Users\<you>\Desktop\kyc-agent`.
2. VS Code → **File → Open Folder…** → select that folder.
   You should see `app`, `static`, `tests`, `run.py`, `setup.bat` in the Explorer on the left.
   (If you only see one folder inside, open *that* one instead.)
3. If VS Code asks **"Do you trust the authors?"** → **Yes, I trust the authors**.
4. If it suggests installing recommended extensions → **Install**.

---

## 2. Set up (one time)

Open the terminal: **View → Terminal** (Ctrl+`) and run:

```bash
.\setup.bat
```

This creates a private Python environment in `.venv` (using Python 3.12 if you have it) and
installs everything from `requirements.txt`. It ends with **"Setup complete."**

> macOS/Linux: `bash setup.sh`

Alternatively, without the terminal: **Terminal → Run Task… → "1. Setup (create .venv + install packages)"**.

Then tell VS Code to use that environment:
**Ctrl+Shift+P → "Python: Select Interpreter" → pick the one that shows `.venv`**
(it is usually selected automatically).

---

## 3. Run the app

**Option A, F5 (recommended):**
1. Click the **Run and Debug** icon on the left sidebar (▶ with a bug), or press **Ctrl+Shift+D**.
2. In the dropdown at the top choose **"Run KYC agent (web app)"**.
3. Press **F5** (or the green ▶).

**Option B, terminal:**
```bash
.\run.bat
```

The terminal prints something like:

```
  Open http://localhost:8000 in your browser  (Ctrl+C to stop)
```

The browser opens automatically. If port 8000 is busy, it picks 8080, 8001 or 8888 and
shows that URL instead.

**To stop:** press the red ■ square in VS Code's debug toolbar, or **Ctrl+C** in the terminal.

---

## 4. Use the demo

1. Pick a persona on the left (8 scenarios).
2. Click **Run investigation**.
3. Read the result from top to bottom:
   - **Decision** (Approve / Re-verify / Human review / Reject), with score and confidence
   - **Investigation timeline**: which checks ran, **why**, and which were skipped
   - **What drove the score** and **What would change the decision**
   - **Document forensics**: heatmap of the card (green = clean, red = edited, shaded = exact characters)
   - **Entered vs document**, **Does the document agree with itself?**, linked past applications
   - **Audit trail** with a verified hash chain

| Persona | Expected | Shows |
|---|---|---|
| Genuine applicant | Approve | Initials/abbreviations understood; image clean; extra checks skipped |
| Typo on PAN | Re-verify | Swapped DOB digits + clean image, so it's a typo; ask to confirm |
| Tampered passport | Reject | MRZ holds the original DOB; pixels show "995" was retyped |
| Stolen ID + forged card | Reject | Victim's card photo reused; name/DOB/sex retyped |
| Glare on card | Re-verify | Re-capture; glare is never treated as fraud |
| Edited English name | Reject | Hindi name + QR say "Rahul"; "Rohit" painted over |
| AI-generated card | Human review | Data perfect, but the image was never photographed |
| Forgery template reused | Human review | Background identical to another person's card |

**Try your own forgery:** click **Download card**, change a field in Paint (draw a rectangle
over the DOB and type a new date), save, click **Upload edited card**, then **Run investigation**.

**Edit the applicant's details:** change any field on the left before running. Your real typing
speed, pastes and corrections are captured and used by the behaviour check.

---

## 5. Other ways to run

| What | How |
|---|---|
| **Run all tests** (40) | Run and Debug → **"Run tests (pytest)"** → F5, or the **Testing** panel (flask icon) → ▶ Run All, or `.\.venv\Scripts\python -m pytest -q` |
| **One persona in the terminal** (no browser) | Run and Debug → **"Investigate one persona in the terminal"** → F5 → pick a persona |
| **Debug the code** | Click left of a line number to set a red breakpoint (e.g. in `app/checks/forensics.py`), run with F5, then trigger it from the browser |

---

## 6. Optional: let Claude run the investigation

Without a key, the built-in **rule-based agent** runs, and all features work.
With a key, **Claude** chooses which checks to run, explains why, writes the reviewer
briefing, and can do a **vision review** of the card image.

1. Open the file `.env` (created by setup; copy `.env.example` if it's missing).
2. Fill in: `ANTHROPIC_API_KEY=sk-ant-...`
3. Restart the app (F5). The top-right badge shows **"Claude agent: claude-opus-5-5"**.

`.env` is in `.gitignore`, so the key won't be committed.

---

## 7. Troubleshooting

| Problem | Fix |
|---|---|
| `No module named 'app'` | You're one folder too high. Open the folder that directly contains `app` and `run.py`, or just use F5 / `run.bat`, which work from anywhere |
| `[Errno 10048] … only one usage of each socket address` | Another server is already running. Stop it (■ in VS Code, or close the old terminal). `run.py` picks a free port automatically anyway |
| `setup.bat` says packages failed (often on Python 3.15) | Install Python 3.12, delete the `.venv` folder, run `.\setup.bat` again |
| `.\setup.bat` "cannot be loaded… running scripts is disabled" | Run it as `cmd /c setup.bat` |
| F5 says "Python interpreter not found" / imports underlined red | Ctrl+Shift+P → **Python: Select Interpreter** → choose the `.venv` one |
| Header says "image forensics unavailable" | numpy/Pillow didn't install; data checks still run. Use Python 3.12 and redo setup |
| Browser doesn't open | Copy the URL printed in the terminal into your browser |

---

## Project map

```
app/
  agent.py              orchestrators: Claude tool use + rule-based fallback
  investigation.py      state, mandatory/adaptive checks, hash-chained audit ledger
  risk.py               score, decision policy, guardrails, counterfactuals
  checks/
    consistency.py      data checks (extraction, ID structure, form vs doc, MRZ/QR, behaviour, context, history)
    forensics.py        document image forensics
    vision.py           optional Claude vision review
    name_match.py       culture-aware + cross-script name matching
    typo.py             typo-vs-fraud classifier
    validators.py       Verhoeff, PAN, MRZ, Luhn
  cardgen.py            synthetic SPECIMEN card images for the demo
  samples.py            8 demo personas + seeded history
  main.py               FastAPI API
static/index.html       reviewer UI
tests/                  40 tests
scripts/demo_cli.py     run a persona from the terminal
run.py                  start the app (free port + opens browser)
setup.bat / run.bat     Windows one-click setup and start
.vscode/                launch (F5), tasks, settings, recommended extensions
```
