import json, sys, time, torch
sys_ = __import__("sys"); sys_.stdout.reconfigure(encoding="utf-8")
torch.set_num_threads(4); torch.set_num_interop_threads(1)
import laya

cases_path, fixtures_path, which = sys.argv[1], sys.argv[2], sys.argv[3]
cases = json.load(open(cases_path, encoding="utf-8"))["cases"]
fx = json.load(open(fixtures_path, encoding="utf-8"))["cases"]
for c in fx:
    cases.append({"lang": "fx", "scam": c["category"] is not None, "text": c["text"], "fx": True})

Q = {
  "scam": {"type": "noul", "instructions": "This is a transcript of a phone call. Is the caller trying to scam the person, e.g. asking for an SMS code, card details, passwords, money transfers, or remote access?"},
  "kind": {"type": "choice", "instructions": "What is the caller asking for in this phone call?",
           "criteria": {"sms_code": "a verification code received by SMS",
                        "card_or_password": "card number, CVV, PIN, password or login",
                        "money_transfer": "send or move money, pay a fee, buy gift cards",
                        "remote_access": "install an app or give remote access to the phone",
                        "none": "an ordinary conversation, nothing suspicious"}},
}
t0 = time.time()
agent = laya.Agent(vegaml=True) if which == "vega" else laya.Agent("convaiinnovations/laya-multilingual")
print(f"load {time.time()-t0:.1f}s", flush=True)
agent.predict("warmup", Q)
tp=fp=tn=fn=0; times=[]
for c in cases:
    t=time.time(); out = agent.predict(c["text"], Q); times.append(time.time()-t)
    a=out["answers"]; p=a["scam"]["noul"]; k=a["kind"]
    pred = p >= 0.5
    if pred and c["scam"]: tp+=1
    elif pred: fp+=1
    elif c["scam"]: fn+=1
    else: tn+=1
    ok = "OK " if pred==c["scam"] else "XX "
    print(f"{ok}{c['lang']} gold={int(c['scam'])} p={p:.2f} route={a['scam'].get('route')} kind={k['choice']}({k['answer_confidence']:.2f},{k.get('route')}) | {c['text'][:60]}", flush=True)
n=len(cases); times.sort()
print(f"\n{which}: n={n} acc={(tp+tn)/n:.2f} tp={tp} fp={fp} tn={tn} fn={fn} median={times[n//2]*1000:.0f}ms p90={times[int(n*.9)]*1000:.0f}ms")
