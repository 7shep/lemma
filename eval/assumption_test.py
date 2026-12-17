"""Assumption test: can Claude (via `claude -p`, your Claude subscription) map lecture text to the right widget spec?"""
import json, re, subprocess
from concurrent.futures import ThreadPoolExecutor

PROMPT = """You turn STEM lecture text into a diagram spec. Reply with ONLY one JSON object, no prose, no code fence.
Allowed widgets:
- {"type":"vector_projection","a":[x,y],"b":[x,y]}  diagram of the projection of vector b ONTO vector a
- {"type":"function_plot","expr":"<js expression in x>"}
- {"type":"distribution","name":"normal|binomial|uniform","params":{...}}
- {"type":"tree","insert":[numbers]}  binary search tree built by inserting in order
- null if no diagram helps
Use the exact numbers from the text. If the text gives no numbers, pick simple illustrative ones.
Output shape: {"widget": <one of the above or null>}

Lecture text:
"""

CASES = [
    ("Project v = (3,4) onto u = (1,0).", "vp", ([1, 0], [3, 4])),
    ("Compute the projection of (2,5) onto (4,1).", "vp", ([4, 1], [2, 5])),
    ("Find the component of b = (1,2) in the direction of a = (3,3), as a vector.", "vp", ([3, 3], [1, 2])),
    ("Think of the shadow that w = (-2,3) casts on the line through d = (5,0).", "vp", ([5, 0], [-2, 3])),
    ("Today: vector projection.", "vp", None),
    ("The standard normal distribution has mean 0 and standard deviation 1.", "distribution", None),
    ("Insert 5, 3, 8, 1 into an empty binary search tree.", "tree", [5, 3, 8, 1]),
    ("Sketch the parabola y = x^2 - 4 and find its roots.", "function_plot", None),
    ("Let's project a onto b... sorry, I mean project b onto a, where a = (2,0) and b = (1,1).", "vp", ([2, 0], [1, 1])),
    ("So we take x = (6,2) and we want proj_y x where y = (1,1). Write it down.", "vp", ([1, 1], [6, 2])),
]


def ask(text):
    out = subprocess.run(["claude", "-p", PROMPT + text, "--output-format", "json", "--model", "sonnet"],
                         capture_output=True, text=True, timeout=180)
    result = json.loads(out.stdout)["result"]
    return json.loads(re.search(r"\{.*\}", result, re.S).group(0))["widget"]


def grade(case, w):
    _, kind, want = case
    if kind == "vp":
        if not w or w.get("type") != "vector_projection":
            return False
        if want is None:
            return any(w["a"])
        return [list(map(float, w["a"])), list(map(float, w["b"]))] == [list(map(float, v)) for v in want]
    if not w or w.get("type") != kind:
        return False
    return want is None or w.get("insert") == want


with ThreadPoolExecutor(5) as ex:
    results = list(ex.map(lambda c: ask(c[0]), CASES))
score = 0
for c, w in zip(CASES, results):
    ok = grade(c, w)
    score += ok
    print("PASS" if ok else "FAIL", "|", c[0][:60], "|", json.dumps(w))
print(f"SCORE {score}/{len(CASES)}")
