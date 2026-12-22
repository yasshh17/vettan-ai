"""
An answer has to be scannable: real headings, a table where the question is a comparison, and
list items short enough to be list items. Narration has to survive that structure.

    python tests/test_answer_structure.py

Whether the model obeys the prompt can't be checked offline; only what it is asked.
"""
import os
import sys

os.environ.setdefault("OPENAI_API_KEY", "test")
os.environ.setdefault("TAVILY_API_KEY", "test")

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import re  # noqa: E402

from agent import research_pipeline as rp  # noqa: E402
from audio.tts import VettanTTS  # noqa: E402

failures = []


def check(label, cond, detail=""):
    print(f"  {'PASS' if cond else 'FAIL'}  {label}{'  ' + detail if detail and not cond else ''}")
    if not cond:
        failures.append(label)


QUERY = "What is the difference between TCP and UDP?"

SOURCES = [
    {
        "title": "TCP vs UDP",
        "url": "https://www.cloudflare.com/learning/ddos/glossary/tcp-udp/",
        "content": "TCP establishes a connection with a handshake; UDP sends datagrams without one.",
        "score": 0.95,
        "query": "tcp vs udp differences",
    },
]


# ---------------------------------------------------------------------------
print("\n[1] The prompt asks for structure a reader can scan")

p = rp._build_synthesis_prompt(QUERY, SOURCES, None)

check("the prompt asks for ## headings", "## " in p and re.search(r"##\s*heading", p, re.I) is not None,
      next((ln.strip() for ln in p.splitlines() if "heading" in ln.lower()), "no heading line"))
check("  ...and no longer for bold text standing in for a heading",
      "**bold section headers**" not in p,
      next((ln.strip() for ln in p.splitlines() if "bold section" in ln), ""))
check("a list item is asked to stay one line",
      re.search(r"list item", p, re.I) is not None,
      next((ln.strip() for ln in p.splitlines() if "list item" in ln.lower()), "no list-item line"))
check("  ...ruling out the bold lead-in followed by a paragraph",
      re.search(r"lead-in", p, re.I) is not None)
check("the prompt tells the model not to end on a conclusion or summary section",
      re.search(r"not end with a conclusion or summary", p, re.I) is not None,
      next((ln.strip() for ln in p.splitlines() if "conclusion" in ln.lower()), "no closing-section line"))
check("every heading is asked to start with ##, so a title is never left as a plain line",
      re.search(r"starting with ##", p, re.I) is not None,
      next((ln.strip() for ln in p.splitlines() if "headings" in ln.lower()), "no heading line"))
check("  ...and headings are not made optional for longer answers", "Organise a longer answer" not in p)
check("  ...and the word cap no longer asks for 300 words from every answer",
      "300-500" not in p, next((ln.strip() for ln in p.splitlines() if "words" in ln.lower()), ""))
check("still no closing summary section", "Key Takeaways" not in p)


# ---------------------------------------------------------------------------
print("\n[2] A table does not reach the narrator as pipes")

tts = VettanTTS.__new__(VettanTTS)  # No API key needed: only the text helpers are exercised.

ANSWER = """## How they differ

TCP and UDP take opposite approaches.

| Property | TCP | UDP |
|---|---|---|
| Connection | Handshake first | None |
| Ordering | Guaranteed | Not guaranteed |

## Which to use

Pick TCP when every byte matters.
"""

speech = tts.prepare_text_for_speech(ANSWER)

check("no pipe characters survive", "|" not in speech, speech[:160])
check("no delimiter row survives", "---" not in speech, speech[:160])
check("each value is spoken with the column it belongs to",
      "Property: Connection. TCP: Handshake first. UDP: None." in speech
      and "Property: Ordering. TCP: Guaranteed. UDP: Not guaranteed." in speech, speech[:300])
check("an empty cell is said, not skipped, so columns can't shift",
      "Property: Ordering. TCP: none. UDP: Not guaranteed." in tts.prepare_text_for_speech(
          "| Property | TCP | UDP |\n|---|---|---|\n| Ordering | | Not guaranteed |"))
ends_on_delimiter = tts.prepare_text_for_speech("| A | B |\n|---|---|")
check("a header and delimiter row with no data speak nothing",
      ends_on_delimiter == "Here is your Vettan AI research report. ", repr(ends_on_delimiter))
citation_row = tts.prepare_text_for_speech(
    "| Property | TCP |\n|---|---|\n| [Source: cdc.gov] | |\n| Speed | Slower |")
dash_row = tts.prepare_text_for_speech("| A | B |\n|---|---|\n| - | - |\n| x | y |")
check("a data row of single dashes is spoken, not mistaken for the delimiter",
      "A: none. B: none." in dash_row and "A: x. B: y." in dash_row, dash_row)
escaped = tts.prepare_text_for_speech("| Cmd | Meaning |\n|---|---|\n| a \\| b | either |")
check("an escaped pipe stays inside its cell",
      "Cmd: a | b. Meaning: either." in escaped, escaped)
no_outer = tts.prepare_text_for_speech("Property | TCP | UDP\n--|--|--\nConnection | Handshake | None")
check("a table written without outer pipes is spoken with its column names",
      "Property: Connection. TCP: Handshake. UDP: None." in no_outer and "--" not in no_outer, no_outer)
bullets = tts.prepare_text_for_speech("Intro.\n\n- first\n- second")
check("the blank line before a bullet list survives",
      "Intro.\n\nfirst\nsecond" in bullets, repr(bullets))
check("a row that held only a citation is not read as an empty sentence",
      "Property: Speed. TCP: Slower." in citation_row and ".\n." not in citation_row and "Source" not in citation_row,
      citation_row)
check("the surrounding prose is untouched", "Pick TCP when every byte matters." in speech)
check("headings are still read as sentences", "How they differ" in speech and "#" not in speech)


# ---------------------------------------------------------------------------
print("\n[2b] The shared speech cases (the browser helper must satisfy the same file)")

import json as _json  # noqa: E402

PREFIX = "Here is your Vettan AI research report. "
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "speech_cases.json")) as fh:
    for case in _json.load(fh):
        got = tts.prepare_text_for_speech(case["input"])[len(PREFIX):]
        check(f"speech: {case['name']}", got == case["spoken"], f"{got!r} != {case['spoken']!r}")
        # Voice mode sends text the browser already prepared; a second pass may drop a leading dash
        # but must not change a spoken word.
        again = tts.prepare_text_for_speech(case["spoken"], intro=False)
        check(f"speech words are stable when prepared twice: {case['name']}",
              re.findall(r"\w+", again) == re.findall(r"\w+", case["spoken"]), f"{again!r}")

check("intro=False leaves out the report intro",
      tts.prepare_text_for_speech("Fusion joins nuclei.", intro=False) == "Fusion joins nuclei.")


# ---------------------------------------------------------------------------
print("\n[3] A long table cannot exceed one request's character limit")

rows = "\n".join(f"| Field {i} | {'detail ' * 12}| {'more detail ' * 12}|" for i in range(120))
long_table = f"| Field | A | B |\n|---|---|---|\n{rows}"

check("precondition: the table is one paragraph and far over the limit",
      "\n\n" not in long_table and len(long_table) > VettanTTS.SAFE_CHUNK_SIZE * 2,
      str(len(long_table)))

prepared = tts.prepare_text_for_speech(long_table)
chunks = tts._smart_chunk(prepared, max_size=VettanTTS.SAFE_CHUNK_SIZE)
oversized = [len(c) for c in chunks if len(c) > VettanTTS.SAFE_CHUNK_SIZE]

check("every chunk fits in one request", not oversized, str(oversized))
check("the rows are spread over several chunks rather than one", len(chunks) > 1, str(len(chunks)))
check("nothing is dropped on the way", "Field 119" in "".join(chunks))

giant_cell = "| Field | Detail |\n|---|---|\n| Notes | " + "word " * 900 + "|"
giant_chunks = tts._smart_chunk(tts.prepare_text_for_speech(giant_cell), max_size=VettanTTS.SAFE_CHUNK_SIZE)
check("one cell longer than the limit is still split to fit",
      all(len(c) <= VettanTTS.SAFE_CHUNK_SIZE for c in giant_chunks), str([len(c) for c in giant_chunks]))
check("  ...without losing any of its words",
      "".join(giant_chunks).count("word") == 900, str("".join(giant_chunks).count("word")))


print("\n" + "=" * 60)
if failures:
    print(f"FAILED ({len(failures)}):")
    for f in failures:
        print("  -", f)
    sys.exit(1)
print("All answer structure checks passed.")
