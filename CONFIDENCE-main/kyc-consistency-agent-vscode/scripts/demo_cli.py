"""Run one demo persona through the agent and print the result (no browser needed).

Usage:  python scripts/demo_cli.py tampered_passport
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.agent import run_investigation  # noqa: E402
from app.samples import PERSONAS, persona, seed_history  # noqa: E402

key = sys.argv[1] if len(sys.argv) > 1 else "tampered_passport"
if key not in PERSONAS:
    sys.exit(f"Unknown persona '{key}'. Choose from: {', '.join(PERSONAS)}")
if os.environ.get("ANTHROPIC_API_KEY") == "":
    os.environ.pop("ANTHROPIC_API_KEY")  # empty value from .env -> use rule-based agent
seed_history()
inv = run_investigation(persona(key))
a = inv.outcome["assessment"]
print(f"\n=== {PERSONAS[key]['title']} ===")
print(f"Decision: {a['decision']}   score {a['score']}   confidence {a['confidence']:.0%}   ({inv.orchestrator})\n")
print("Investigation:")
for t in inv.timeline:
    pts = f"  [+{t['risk_points']}]" if t["risk_points"] else ""
    print(f"  {t['step']}. {t['check']}{pts}\n     why: {t['reason']}\n     {t['summary']}")
for s in inv.skipped:
    print(f"  -  {s['check']} skipped: {s['reason']}")
print("\nTop drivers:")
for d in a["top_drivers"]:
    print(f"  +{d['points']:>4}  {d['description']}")
if a["counterfactuals"]:
    c = a["counterfactuals"][0]
    print(f"\nWhat would change it: without \"{c['remove'][:90]}\" -> {c['new_decision']}")
print(f"\nBriefing: {inv.outcome['briefing']}")
print(f"Audit chain verified: {inv.ledger.verify()}  head {inv.ledger.head[:16]}...")
