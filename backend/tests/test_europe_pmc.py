import asyncio
import os
import sys
import time

os.environ.setdefault("OPENAI_API_KEY", "test")
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import httpx

from agent import europe_pmc as ep
from agent import evidence_map as em

failures = []


def check(label, cond, detail=""):
    print(f"  {'PASS' if cond else 'FAIL'}  {label}{'  ' + detail if detail and not cond else ''}")
    if not cond:
        failures.append(label)


print("[1] Paper IDs in addresses")
CAT = ("doi", "10.3389/fvets.2024.1358797")
for url, want in [
    ("https://www.frontiersin.org/articles/10.3389/fvets.2024.1358797/full", CAT),
    ("https://www.frontiersin.org/journals/veterinary-science/articles/10.3389/fvets.2024.1358797/pdf", CAT),
    ("https://doi.org/10.3389%2FFVETS.2024.1358797", CAT),
    ("https://pmc.ncbi.nlm.nih.gov/articles/PMC11074407/", ("pmcid", "PMC11074407")),
    ("https://www.ncbi.nlm.nih.gov/pmc/articles/pmc11074407/#ref1", ("pmcid", "PMC11074407")),
    ("https://europepmc.org/article/PMC/PMC11074407", ("pmcid", "PMC11074407")),
    ("https://europepmc.org/article/MED/38716231", ("pmid", "38716231")),
    ("https://pubmed.ncbi.nlm.nih.gov/38716231/", ("pmid", "38716231")),
    ("https://www.ncbi.nlm.nih.gov/pubmed/38716231", ("pmid", "38716231")),
    ("https://onlinelibrary.wiley.com/doi/full/10.1111/ajco.70006?af=R", ("doi", "10.1111/ajco.70006")),
    ("https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0123456&type=printable",
     ("doi", "10.1371/journal.pone.0123456")),
    ("https://www.biorxiv.org/content/10.1101/2020.01.30.927871v2.full.pdf", ("doi", "10.1101/2020.01.30.927871")),
    ("https://www.thelancet.com/journals/lancet/article/doi/10.1016/S0140-6736(20)30183-5/fulltext",
     ("doi", "10.1016/s0140-6736(20)30183-5")),
    ("https://www.nature.com/articles/s41586-020-2649-2", ("doi", "10.1038/s41586-020-2649-2")),
    ("https://www.nature.com/articles/d41586-020-00001-1", None),
    ("https://www.nature.com/articles/nature12373.pdf", ("doi", "10.1038/nature12373")),
    ("https://www.nature.com/articles/s41586-020-2649-2_reference.pdf", ("doi", "10.1038/s41586-020-2649-2")),
    ("https://www.nature.com/articles/nm.1234", ("doi", "10.1038/nm.1234")),
    ("https://www.researchsquare.com/article/rs-9290362/v1", ("doi", "10.21203/rs.3.rs-9290362/v1")),
    ("https://academic.oup.com/nar/article-abstract/doi/10.1093/nar/gkaa1100/6006204",
     ("doi", "10.1093/nar/gkaa1100")),
    ("https://www.biorxiv.org/content/10.1101/2020.01.30.927871v2.full.pdf+html",
     ("doi", "10.1101/2020.01.30.927871")),
    ("https://blog.example.com/critique?paper=https://doi.org/10.1038/s41586-020-2649-2", None),
    ("https://www.altmetric.com/details?doi=10.1038/s41586-020-2649-2", None),
    ("https://doi.org/10.1234/a%5C", None),
    ("https://newsinhealth.nih.gov/2019/06/sleep", None),
    ("https://www.nih.gov/2024/news", None),
    ("https://example.org/articles/PMC11074407", None),
    ("https://example.org/2024/10/magnesium", None),
    ("http://[bad", None),
    ("", None),
]:
    check(url or "(empty)", ep.paper_id(url) == want, str(ep.paper_id(url)))


print("\n[2] Paper text")
XML = """<?xml version="1.0"?><!DOCTYPE article PUBLIC "x" "x.dtd">
<article><front><article-meta><abstract><sec><title>Aim</title><p>We report one cat.</p></sec></abstract>
<abstract abstract-type="short"><p>Short version.</p></abstract></article-meta></front>
<body><p>Opening words.</p>
<sec><title>2. Case description</title>
  <sec><title>2.1 Diagnosis</title><p>Platelets were high (1,231 \u00d7 10<sup>9</sup>/L) (<xref ref-type="bibr">1</xref>,
    <xref ref-type="bibr">2</xref>). The loop was dark (<xref ref-type="fig">Figure 3B</xref>).<sup><xref
    ref-type="bibr">4-8</xref></sup> <xref ref-type="bibr">Smith et al. (2020)</xref> agree.
    <fig><label>FIGURE 3</label><caption><p>Dark loop of bowel</p></caption></fig></p>
    <p>p53 was not |tested|.</p>
    <list><list-item><p>Fluids</p></list-item><list-item><p>Surgery</p></list-item></list></sec></sec>
<sec><title>Author contributions</title><p>AB wrote it.</p></sec>
<sec><title>Disclosure to owners</title><p>Owners were told.</p></sec></body>
<back><ref-list><ref><p>Old paper.</p></ref></ref-list></back>
<floats-group><table-wrap><label>Table 1</label><caption><title>Outcomes<xref ref-type="table-fn">*</xref></title></caption>
<table><thead><tr><th rowspan="2">Group</th><th colspan="2">Disease</th></tr><tr><th>Mild</th><th>Severe</th></tr></thead>
<tbody><tr><td colspan="3">Age</td></tr><tr><td rowspan="2">Cats</td><td>4</td><td>5</td></tr>
<tr><td>6</td><td/></tr></tbody></table><table-wrap-foot><fn><p>Plus-minus values</p></fn></table-wrap-foot></table-wrap>
<table-wrap><label>Table 2</label><table><tr><th>Sign</th><th>Cats (N=4)</th></tr><tr><td>Fever</td><td>3</td></tr></table>
</table-wrap></floats-group></article>"""
got = ep.to_text(XML.encode())
want = """## Abstract
We report one cat.
## Main text
Opening words.
## Diagnosis
Platelets were high (1,231 \u00d7 10^9/L). The loop was dark (Figure 3B). Smith et al. (2020) agree.
p53 was not \u2223tested\u2223.
- Fluids
- Surgery
## Disclosure to owners
Owners were told.
### Figure 3 caption
Dark loop of bowel.
### Table 1
Outcomes.
Group | Disease Mild | Disease Severe
Age | - | -
Cats | 4 | 5
Cats | 6 | -
Plus-minus values.
### Table 2
Sign | Cats (N=4) |
Fever | 3 |"""
for line in want.split("\n"):
    check(line, line in got.split("\n"))
check("nothing else, in this order", got == want, got)
check("no body means no full text", ep.to_text(b"<article><front/></article>") is None)
check("an empty body means no full text", ep.to_text(b"<article><body><sec/></body></article>") is None)
check("a file that declares entities is refused",
      ep.to_text(XML.replace('"x.dtd"', '"x.dtd" [<!ENTITY a "b">]').encode()) is None)
check("a UTF-16 file can't hide an entity",
      ep.to_text(XML.replace('"x.dtd"', '"x.dtd" [<!ENTITY a "b">]').replace("<?xml version=\"1.0\"?>", "")
                 .encode("utf-16")) is None)
check("an oversized file is refused", ep.to_text(XML.encode() + b" " * ep.MAX_XML_BYTES) is None)


MML = 'xmlns:mml="http://www.w3.org/1998/Math/MathML"'


def body(inner):
    return ep.to_text(f"<article {MML}><body><sec><title>Results</title>{inner}</sec></body></article>".encode())


for label, inner, want in [
    ("a power in maths", "2\u00d7<mml:msup><mml:mn>10</mml:mn><mml:mn>6</mml:mn></mml:msup> CFU", "2\u00d710^6 CFU"),
    ("a negative power in maths", "<mml:msup><mml:mn>10</mml:mn><mml:mrow><mml:mo>\u2212</mml:mo><mml:mn>7</mml:mn>"
     "</mml:mrow></mml:msup>", "10^\u22127"),
    ("a power written with an en dash", "10<sup>\u20138</sup> W", "10^\u20138 W"),
    ("a power inside italics", "10<italic><sup>6</sup></italic> cells", "10^6 cells"),
    ("a fraction", "<mml:mfrac><mml:mn>1</mml:mn><mml:mn>2</mml:mn></mml:mfrac> dose", "1/2 dose"),
    ("a fraction of sums", "<mml:mfrac><mml:mi>a+b</mml:mi><mml:mn>2</mml:mn></mml:mfrac>", "(a+b)/2"),
    ("a subscript and power", "<mml:msubsup><mml:mi>x</mml:mi><mml:mn>1</mml:mn><mml:mn>2</mml:mn></mml:msubsup>",
     "x_1^2"),
    ("a decimal power", "titer was 10<sup>7.1</sup> TCID<sub>50</sub>/mL", "titer was 10^7.1 TCID50/mL"),
    ("a range of powers", "10<sup>6\u20138</sup> cells", "10^(6\u20138) cells"),
    ("a power in a formula", "10<inline-formula><sup>6</sup></inline-formula> cells", "10^6 cells"),
    ("a power with a symbol", "2<sup>\u2212\u0394\u0394Ct</sup>", "2^\u2212\u0394\u0394Ct"),
    ("an ordinal stays a word", "the 5<sup>th</sup> day", "the 5th day"),
    ("brackets in maths", "<mml:mfenced><mml:mi>T</mml:mi><mml:mn>2</mml:mn></mml:mfenced>", "(T, 2)"),
    ("a TeX copy of a formula", "<mml:semantics><mml:mn>5</mml:mn><mml:annotation>5</mml:annotation></mml:semantics>",
     "5"),
    ("a formula with only TeX", "rose by <inline-formula><tex-math>2.5</tex-math></inline-formula> fold",
     "rose by [formula] fold"),
]:
    check(f"{label} keeps its value", body(f"<p>{inner}</p>") == f"## Results\n{want}", body(f"<p>{inner}</p>"))

PROSE = ["We measured cytokines (TNF-\u03b1,IL-6,IL-1\u03b2) in every cat.", "p53 was high in all of them.",
         "Statistical methods", "# of patients who died was 12 in all.",
         "He said \u201cyes,\u201d then \u201cno,\u201d and left.", "BMI = W/H2",
         "The last paragraph has no full stop"]
text = body("".join(f"<p>{p}</p>" for p in PROSE))
units = em.split_units(text, structured=True)
check("every paragraph of a paper can be cited, under its own section",
      [(u["heading"], u["columns"], text[u["start"]:u["end"]]) for u in units] == [("Results", None, p) for p in PROSE],
      str(units))
table = em.split_units(body("<table-wrap><label>Extended Data Table 3</label><caption><p>Outcomes by group</p></caption>"
                            "<table><tr><th>n</th><th>Mild</th><th>Severe</th></tr><tr><td>4</td><td>1</td><td>3</td>"
                            "</tr></table></table-wrap><p>Text.</p>"), structured=True)
check("a table keeps its caption and columns, and is marked as one",
      [(u["heading"], u["columns"], u["caption"]) for u in table]
      == [("Results", None, False), ("Extended Data Table 3", None, True),
          ("Extended Data Table 3", "n | Mild | Severe", True)], str(table))
short_row = em.split_units(body("<table-wrap><label>Table 1</label><table><tr><th>Sign</th><th>A</th><th>B</th></tr>"
                                "<tr><td>Older cats</td></tr><tr><td>Cough</td><td>7</td><td>8</td></tr></table>"
                                "</table-wrap><p>Text.</p>"), structured=True)
check("a one-cell row doesn't end the table", [u["columns"] for u in short_row][1:] == ["Sign | A | B"] * 2,
      str(short_row))
check("numbered titles lose only their number",
      [ep._NUMBERING.sub("", t) for t in ("3 Results", "3. Results", "2.1 Cats", "1.5 mg dose", "2019 Outbreak")]
      == ["Results", "Results", "Cats", "1.5 mg dose", "2019 Outbreak"])
started = time.monotonic()
body("<p>" + " " * 400_000 + "(" * 50_000 + "</p>")
check("a run of spaces doesn't stall the server", time.monotonic() - started < 2)
huge = ("<table-wrap><label>Table 1</label><table>" + f"<tr>{'<td colspan=\"9999\" rowspan=\"9999\">x</td>' * 3}</tr>" * 3000
        + "</table></table-wrap><p>Text.</p>")
check("a table can't blow up the text", len(body(huge)) < 2_000_000, str(len(body(huge))))


print("\n[3] Lookup")
RECORDS = [
    {"source": "MED", "id": "38716231", "pmid": "38716231", "pmcid": "PMC11074407", "doi": "10.3389/fvets.2024.1358797",
     "title": "Case report: a <i>cat</i>.", "isOpenAccess": "Y", "inEPMC": "Y", "pubYear": "2024",
     "journalInfo": {"journal": {"title": "Frontiers in veterinary science"}},
     "pubTypeList": {"pubType": ["Journal Article", "Case Reports"]},
     "abstractText": "<h4>Aim</h4>To report 10<sup>9</sup> cells &amp; one cat.<h4>Result</h4>It lived (p &lt; 0.05)."},
    {"source": "MED", "id": "7", "pmid": "7", "doi": "10.1111/VSU.13975", "title": "Dog.", "isOpenAccess": "N",
     "inEPMC": "N", "pubYear": "2023", "journalInfo": {"journal": {"title": "Lancet (London, England)"}},
     "pubTypeList": {"pubType": ["Retracted Publication"]}},
    {"source": "PPR", "id": "PPR1", "doi": "10.1101/2020.01.30.927871", "title": "Preprint", "isOpenAccess": "N",
     "inEPMC": "N", "pubYear": "2020", "bookOrReportDetails": {"publisher": "bioRxiv"},
     "pubTypeList": {"pubType": ["Preprint"]}},
    {"source": "MED", "id": "9", "pmid": "9", "doi": "10.9999/other", "title": "Unasked", "pubTypeList": None},
]
CAT_DOI = "https://www.frontiersin.org/articles/10.3389/fvets.2024.1358797/full"
CAT_PMC = "https://pmc.ncbi.nlm.nih.gov/articles/PMC11074407/"
DOG = "https://onlinelibrary.wiley.com/doi/10.1111/vsu.13975"
PRE = "https://www.biorxiv.org/content/10.1101/2020.01.30.927871v1"
UNKNOWN = "https://doi.org/10.9999/missing"
WEB = "https://example.org/cats"
sent = []


def find(urls, search=200, xml=200, delay=0.0, time_limit=5.0):
    sent.clear()

    async def handler(request):
        sent.append(request)
        if request.url.path.endswith("/search"):
            return httpx.Response(search, json={"resultList": {"result": RECORDS}})
        await asyncio.sleep(delay)
        return httpx.Response(xml, content=XML.encode())

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await ep.find_papers(client, urls, time_limit)

    return asyncio.run(run())


papers = find([CAT_DOI, CAT_PMC, DOG, PRE, UNKNOWN, WEB])
check("only links with a record come back", set(papers) == {CAT_DOI, CAT_PMC, DOG, PRE}, str(set(papers)))
check("two links to one paper share one record", papers[CAT_DOI] is papers[CAT_PMC])
check("  ...and one full text", [r.url.path.rsplit("/", 2)[-2:] for r in sent[1:]] == [["PMC11074407", "fullTextXML"]],
      str(sent))
check("  ...asked for in one search", len(sent) == 2 and "example.org" not in str(sent[0].url))
cat = papers[CAT_DOI]
check("the record gives kind, title and journal",
      (cat["kind"], cat["title"], cat["published"])
      == ("case_report", "Case report: a cat", "Frontiers in veterinary science \u00b7 2024"), str(cat))
check("the abstract is plain text", cat["abstract"] == "## Abstract\nTo report 10^9 cells & one cat.\nIt lived (p < 0.05).",
      repr(cat["abstract"]))
check("the open paper has its text", cat["text"] == got)
check("a retraction is seen", papers[DOG]["retracted"] and not cat["retracted"])
def retracted(types, title="A cat", source="MED"):
    return ep._paper({"source": source, "title": title, "pubTypeList": {"pubType": types}})["retracted"]


check("a removed or withdrawn preprint is seen", retracted(["Preprint", "Preprint-removal"])
      and retracted(["Preprint-withdrawal"]) and retracted(["Preprint"], "WITHDRAWN: A cat", "PPR")
      and retracted(["Preprint"], "Retracted article: A cat"))
check("  ...but not a retraction notice, or a title that uses the word",
      not retracted(["Retraction of Publication"]) and not retracted([], "Withdrawn patients in cat trials"))
check("  ...nor an outdated Cochrane review", not retracted(["Review"], "WITHDRAWN: Interventions for obese cats"))
check("a journal is named without its library suffix", papers[DOG]["published"] == "Lancet \u00b7 2023",
      str(papers[DOG]["published"]))
check("a preprint is a paper with its server",
      (papers[PRE]["kind"], papers[PRE]["published"]) == ("paper", "bioRxiv \u00b7 2020"), str(papers[PRE]))
check("every request goes to Europe PMC", {r.url.host for r in sent} == {"www.ebi.ac.uk"})
check("no paper links means no request", find([WEB]) == {} and not sent)
check("a failed search gives None", find([CAT_DOI], search=503) is None)
failed = find([CAT_DOI], xml=500)
check("a failed full text keeps the record", failed[CAT_DOI]["text"] is None and failed[CAT_DOI]["abstract"])
check("a full text over the limit is dropped",
      (lambda cap: (setattr(ep, "MAX_XML_BYTES", 100), find([CAT_DOI])[CAT_DOI]["text"],
                    setattr(ep, "MAX_XML_BYTES", cap))[1])(ep.MAX_XML_BYTES) is None)
slow = find([CAT_DOI], delay=2.0, time_limit=0.3)
check("a slow full text is given up, not waited for", slow[CAT_DOI]["text"] is None and slow[CAT_DOI]["title"])

print()
if failures:
    print(f"FAILED: {len(failures)}")
    for f in failures:
        print(f"  - {f}")
    sys.exit(1)
print("All Europe PMC checks passed.")
