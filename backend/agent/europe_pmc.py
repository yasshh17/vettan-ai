"""Looks up an answer's sources in Europe PMC: what each paper is, whether it was retracted, and its text."""
import asyncio
import html
import logging
import re
import xml.etree.ElementTree as ET
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import unquote, urlsplit

import httpx

logger = logging.getLogger(__name__)

API = "https://www.ebi.ac.uk/europepmc/webservices/rest"
TIME_LIMIT = 25.0
MAX_XML_BYTES = 5_000_000
MAX_TABLE_ROWS = 2000
MAX_TEXT_CHARS = 1_000_000

PaperId = Tuple[str, str]

_DOI = re.compile(r"10\.\d{4,9}/[^\s\"<>?#&\\]+")
_DOI_TAIL = re.compile(
    r"(?:/(?:full|pdf|epdf|pdfdirect|abstract|fulltext|full-text|html|meta|references|figures)"
    r"|\.(?:pdf|pdf\+html|full|full-text|abstract|html|short|long|supplementary-material)|[.,;/])$", re.IGNORECASE)
_OUP_ARTICLE = re.compile(r"^(10\.1093/.+)/\d{5,}$")
_PREPRINT_VERSION = re.compile(r"^(10\.(?:1101|64898)/.*\d)v\d+$")
_NATURE_ARTICLE = re.compile(r"^/articles/(s\d{5}-[\da-z-]+|[a-z]{2,}[.\d]*\d)(?=$|/|\.pdf|_)")
_RESEARCH_SQUARE = re.compile(r"^/article/(rs-\d+/v\d+)")
_PMCID = re.compile(r"/(PMC\d+)", re.IGNORECASE)
_PMID = re.compile(r"^/(?:pubmed|(?:article|abstract)/med)/(\d+)(?:/|$)", re.IGNORECASE)
_PUBMED_PAGE = re.compile(r"^/(\d+)(?:/|$)")

_SKIP_SECTION = re.compile(
    r"^(?:author.? contributions?|authorship|(?:conflicts?|declarations?|competing|disclosures?)\b.*interests?"
    r"|disclosures?|funding.*|acknowledge?ments?|data availability.*|ethics statement|supporting information"
    r"|supplementary (?:materials?|information|data)|associated data|references|publisher.s note|abbreviations)$",
    re.IGNORECASE)
_SKIP_TAGS = {"tex-math", "graphic", "inline-graphic", "media", "alt-text", "long-desc", "object-id", "annotation", "annotation-xml",
              "supplementary-material", "ref-list", "fn-group", "sec-meta", "title", "label"}
_FLOATS = {"fig", "table-wrap"}
_SPACED = {"break", "p", "title", "list-item", "mtr", "mtd"}
_MATH = {"msup", "msub", "msubsup", "mfrac", "msqrt", "mroot", "mfenced"}
_FORMULAS = {"inline-formula", "disp-formula"}
_REF_MARK = re.compile(r"^[\s\[(]*\d{1,3}[a-z]?(?:\s*[-\u2013,]\s*\d{1,3}[a-z]?)*[\s\])]*$")
_EMPTY_BRACKETS = re.compile(r"\s*[\[(][\s,;\u2013-]*[\])]")
_EXPONENT = re.compile(r"^[-+\u2212\u2013]|\d")
_NUMBERING = re.compile(r"^\d{1,2}(?:\.\d{1,2})*\.?\s+(?=[A-Z])")
_RETRACTED_TITLE = re.compile(r"^\W*(?:RETRACTED\b|Retracted(?: \w+)?:)")
_WITHDRAWN_TITLE = re.compile(r"^\W*(?:WITHDRAWN\b|Withdrawn(?: \w+)?:)")
_FIGURE_LABEL = re.compile(r"^fig(?:ure|\.)?\s*(\S+?)[.:]?$", re.IGNORECASE)
_TABLE_LABEL = re.compile(r"^table\s*(\S+?)[.:]?$", re.IGNORECASE)
_SPACE = re.compile(r"\s+")
# Library titles add a place or a long form: "Lancet (London, England)", "Veterinary surgery : VS".
_TITLE_EXTRA = re.compile(r"\s*(?:\(| : ).*$")

_HTML_HEADING = re.compile(r"<h\d>.*?</h\d>", re.IGNORECASE | re.DOTALL)
_HTML_EXPONENT = re.compile(r"(?<=\d)<sup>([^<]*)</sup>", re.IGNORECASE)
_HTML_BLOCK = re.compile(r"</?(?:p|br|div|li|ul|ol)\b[^>]*>", re.IGNORECASE)
_HTML_TAG = re.compile(r"</?[a-zA-Z][^>]*>")


def paper_id(url: str) -> Optional[PaperId]:
    try:
        parts = urlsplit(url or "")
        host = (parts.hostname or "").lower()
    except ValueError:
        return None
    library = host == "nih.gov" or host.endswith(".nih.gov") or host in ("europepmc.org", "www.europepmc.org")
    if library:
        if m := _PMCID.search(parts.path):
            return "pmcid", m.group(1).upper()
        if m := (_PUBMED_PAGE if host == "pubmed.ncbi.nlm.nih.gov" else _PMID).match(parts.path):
            return "pmid", m.group(1)
    if host in ("nature.com", "www.nature.com") and (m := _NATURE_ARTICLE.match(parts.path)):
        return "doi", f"10.1038/{m.group(1)}".lower()
    if host in ("researchsquare.com", "www.researchsquare.com") and (m := _RESEARCH_SQUARE.match(parts.path)):
        return "doi", f"10.21203/rs.3.{m.group(1)}"
    # Only PLOS keeps its own DOI in the query; elsewhere it names a paper the page is about.
    address = unquote(f"{parts.path}?{parts.query}" if host == "journals.plos.org" else parts.path)
    m = _DOI.search(address)
    # A backslash would break the shared search query for every other source.
    if not m or "\\" in address:
        return None
    doi = m.group(0)
    while (shorter := _DOI_TAIL.sub("", doi)) != doi:
        doi = shorter
    doi = _OUP_ARTICLE.sub(r"\1", doi)
    return "doi", _PREPRINT_VERSION.sub(r"\1", doi).lower()


def _clause(pid: PaperId) -> str:
    kind, value = pid
    return {"doi": f'DOI:"{value}"', "pmcid": f"PMCID:{value}", "pmid": f"(EXT_ID:{value} AND SRC:MED)"}[kind]


def _plain(markup: str) -> str:
    text = _HTML_HEADING.sub("\n", markup or "")
    text = _HTML_TAG.sub("", _HTML_BLOCK.sub("\n", _HTML_EXPONENT.sub(lambda m: _power(m.group(1).strip()), text)))
    lines = [_prose(line) for line in html.unescape(text).split("\n")]
    return "\n".join(line for line in lines if line)


def _paper(record: Dict[str, Any]) -> Dict[str, Any]:
    types = [str(t).lower() for t in (record.get("pubTypeList") or {}).get("pubType") or []]
    journal = ((record.get("journalInfo") or {}).get("journal") or {}).get("title")
    venue = _TITLE_EXTRA.sub("", journal or "") or (record.get("bookOrReportDetails") or {}).get("publisher")
    abstract = _plain(record.get("abstractText") or "")
    title = _SPACE.sub(" ", _plain(record.get("title") or "")).removesuffix(".")
    is_open = record.get("isOpenAccess") == "Y"
    return {
        "key": f"{record.get('source')}:{record.get('id')}",
        "pmcid": record.get("pmcid"),
        "open": is_open,
        "free": is_open or record.get("inEPMC") == "Y",
        # Cochrane also titles outdated reviews "WITHDRAWN", and those weren't retracted.
        "retracted": bool(_RETRACTED_TITLE.match(title)
                          or record.get("source") == "PPR" and _WITHDRAWN_TITLE.match(title)) or any(
            t.startswith("retracted") or t in ("preprint-removal", "preprint-withdrawal") for t in types),
        "kind": "case_report" if {"case reports", "case-report"} & set(types) else "paper",
        "title": title,
        "published": " \u00b7 ".join(str(x) for x in (venue, record.get("pubYear")) if x) or None,
        "abstract": f"## Abstract\n{abstract}" if abstract else None,
        "text": None,
    }


async def _lookup(client: httpx.AsyncClient, ids: Dict[str, PaperId]) -> Dict[str, Dict[str, Any]]:
    response = await client.get(f"{API}/search", params={
        "query": " OR ".join(_clause(pid) for pid in dict.fromkeys(ids.values())),
        "format": "json", "resultType": "core", "pageSize": 100,
    })
    response.raise_for_status()
    records: Dict[PaperId, Dict[str, Any]] = {}
    for record in response.json()["resultList"]["result"]:
        paper = _paper(record)
        for kind in ("doi", "pmcid", "pmid"):
            value = str(record.get(kind) or "")
            if value:
                records.setdefault((kind, value.lower() if kind == "doi" else value), paper)
    return {url: records[pid] for url, pid in ids.items() if pid in records}


async def _full_text(client: httpx.AsyncClient, pmcid: str) -> Optional[str]:
    xml = bytearray()
    async with client.stream("GET", f"{API}/{pmcid}/fullTextXML") as response:
        response.raise_for_status()
        async for chunk in response.aiter_bytes():
            xml += chunk
            if len(xml) > MAX_XML_BYTES:
                return None
    return await asyncio.to_thread(to_text, bytes(xml))


async def find_papers(client: httpx.AsyncClient, urls: List[str],
                      time_limit: float = TIME_LIMIT) -> Optional[Dict[str, Dict[str, Any]]]:
    """Papers by source URL, or None when Europe PMC didn't answer."""
    ids = {url: pid for url in urls if (pid := paper_id(url))}
    if not ids:
        return {}
    loop = asyncio.get_running_loop()
    deadline = loop.time() + time_limit
    try:
        papers = await asyncio.wait_for(_lookup(client, ids), time_limit)
    except Exception as e:
        logger.warning("Europe PMC lookup failed: %s", type(e).__name__)
        return None

    async def read(paper: Dict[str, Any]) -> None:
        try:
            paper["text"] = await asyncio.wait_for(_full_text(client, paper["pmcid"]), deadline - loop.time())
        except Exception as e:
            logger.warning("Europe PMC full text failed: %s", type(e).__name__)

    wanted = {p["key"]: p for p in papers.values() if p["open"] and p["pmcid"] and not p["retracted"]}
    await asyncio.gather(*(read(p) for p in wanted.values()))
    return papers


def _prose(text: str) -> str:
    # A line with two pipes would be read as a table row.
    return _EMPTY_BRACKETS.sub("", _SPACE.sub(" ", text)).replace("|", "\u2223").strip()


def _is_marker(xref: ET.Element) -> bool:
    kind = xref.get("ref-type")
    return kind in ("fn", "table-fn") or kind == "bibr" and bool(_REF_MARK.match("".join(xref.itertext())))


def _wrapped(part: str) -> str:
    return part if re.fullmatch(r"[-+\u2212\u2013]?[\w.]*", part) else f"({part})"


def _power(part: str) -> str:
    # 10<sup>7.1</sup> must not become 107.1.
    return f"^{_wrapped(part)}" if _EXPONENT.search(part) else part


def _math(node: ET.Element, tag: str, parts: List[str]) -> str:
    if tag == "mfenced":
        return f"{node.get('open', '(')}{', '.join(parts)}{node.get('close', ')')}"
    if tag == "mroot" and len(parts) == 2:
        return f"({parts[0]})^(1/{parts[1]})"
    if tag == "msub" and len(parts) == 2:
        return f"{parts[0]}_{_wrapped(parts[1])}"
    if tag == "mfrac" and len(parts) == 2:
        return f"{_wrapped(parts[0])}/{_wrapped(parts[1])}"
    if tag == "msup" and len(parts) == 2:
        return f"{parts[0]}^{_wrapped(parts[1])}"
    if tag == "msubsup" and len(parts) == 3:
        return f"{parts[0]}_{_wrapped(parts[1])}^{_wrapped(parts[2])}"
    if tag == "msqrt":
        return f"\u221a({''.join(parts)})"
    return "".join(parts)


def _write(node: ET.Element, out: List[str], floats: List[ET.Element]) -> None:
    if node.text:
        out.append(node.text)
    for child in node:
        tag = child.tag.rsplit("}", 1)[-1]
        if tag in _FLOATS:
            floats.append(child)
        elif tag == "xref" and _is_marker(child):
            pass
        elif tag == "sup":
            if not any(_is_marker(x) for x in child.iter("xref")):
                inner = _raw(child, floats).strip()
                out.append((_power(inner) if out and out[-1][-1].isdigit() else inner) or " ")
        elif tag in _MATH:
            out.append(_math(child, tag, [_raw(part, floats).strip() for part in child]) or " ")
        elif tag in _FORMULAS:
            # A formula given only as an image or TeX leaves a visible gap, not a silent one.
            start = len(out)
            _write(child, out, floats)
            if not "".join(out[start:]).strip():
                out.append("[formula]")
        elif tag not in _SKIP_TAGS or tag == "title":
            if tag in _SPACED:
                out.append(" ")
            _write(child, out, floats)
            if tag in _SPACED:
                out.append(" ")
        if child.tail:
            out.append(child.tail)


def _raw(node: ET.Element, floats: List[ET.Element]) -> str:
    out: List[str] = []
    _write(node, out, floats)
    return "".join(out)


def _text(node: Optional[ET.Element], floats: Optional[List[ET.Element]] = None) -> str:
    return _prose(_raw(node, floats if floats is not None else [])) if node is not None else ""


def _sentence(text: str) -> str:
    # Without a full stop, a short caption would be taken for a heading.
    return text if not text or text[-1] in ".!?" else f"{text}."


def _span(cell: ET.Element, name: str) -> int:
    value = cell.get(name) or "1"
    return min(max(int(value), 1), 30) if value.isdigit() and len(value) < 5 else 1


def _grid(rows: List[ET.Element], heading: bool) -> List[List[str]]:
    grid: List[List[str]] = []
    carried: Dict[int, Tuple[int, str]] = {}
    size = 0
    for row in rows[:MAX_TABLE_ROWS]:
        cells = [c for c in row if c.tag in ("td", "th")]
        line: List[str] = []

        def fill() -> None:
            while len(line) in carried:
                left, value = carried.pop(len(line))
                if left > 1:
                    held[len(line)] = (left - 1, value)
                line.append(value)

        held: Dict[int, Tuple[int, str]] = {}
        for cell in cells:
            fill()
            value = _text(cell)
            width, height = _span(cell, "colspan"), _span(cell, "rowspan")
            # A body cell across the whole row is a sub-heading, so it isn't repeated.
            repeat = heading or len(cells) > 1 and len(value) <= 200
            for n in range(width):
                shown = value if repeat or n == 0 else ""
                if height > 1:
                    held[len(line)] = (height - 1, shown)
                line.append(shown)
        fill()
        carried = held
        grid.append(line)
        size += sum(map(len, line))
        if size > MAX_TEXT_CHARS:
            break
    return grid


def _row(cells: List[str]) -> str:
    # split_units needs two pipes to see a table row.
    return " | ".join(c or "-" for c in cells) + (" |" if len(cells) == 2 else "")


def _table(table: ET.Element) -> List[str]:
    head = [tr for part in table.findall("thead") for tr in part.findall("tr")]
    body = [tr for part in [*table.findall("tbody"), table] for tr in part.findall("tr")]
    if not head and body:
        head, body = body[:1], body[1:]
    header = _grid(head, heading=True)
    columns = [" ".join(dict.fromkeys(r[i] for r in header if i < len(r) and r[i]))
               for i in range(max((len(r) for r in header), default=0))]
    rows = [r for r in _grid(body, heading=False) if any(r)]
    if len(columns) < 2:
        return [_sentence(" ".join(c for c in r if c)) for r in rows]
    # A row without pipes would end the table, and the next row would be taken for its header.
    return [_row(columns), *(_row(r + [""] * (len(columns) - len(r))) for r in rows)]


def _float_lines(node: ET.Element) -> Tuple[str, List[str]]:
    label = _text(node.find("label"))
    caption = _sentence(_text(node.find("caption")))
    if node.tag == "fig":
        m = _FIGURE_LABEL.match(label)
        return f"Figure {m.group(1)} caption" if m else f"{label or 'Figure'} caption", [caption]
    m = _TABLE_LABEL.match(label)
    lines = [caption]
    for table in node.iter("table"):
        lines += _table(table)
    lines += [_sentence(_text(p)) for foot in node.findall("table-wrap-foot") for p in foot.iter("p")]
    return f"Table {m.group(1)}" if m else label or "Table", lines


def to_text(xml: bytes) -> Optional[str]:
    """One line per paragraph under "## Section", captions and tables under "### "; None when there is no body."""
    # A null byte means UTF-16, which would hide an entity from the check beside it.
    if len(xml) > MAX_XML_BYTES or b"<!ENTITY" in xml or b"\0" in xml:
        return None
    root = ET.fromstring(xml)
    body = root.find("body")
    if body is None:
        return None
    lines: List[str] = []
    floats: List[ET.Element] = []
    shown: Optional[str] = None

    def add(heading: str, line: str, mark: str = "##") -> None:
        nonlocal shown
        if not line:
            return
        if heading != shown:
            lines.append(f"{mark} {heading}")
            shown = heading
        lines.append(line)

    def walk(node: ET.Element, heading: str) -> None:
        for child in node:
            if child.tag in _FLOATS:
                floats.append(child)
            elif child.tag == "sec":
                title = _NUMBERING.sub("", _text(child.find("title")))
                if not _SKIP_SECTION.match(title.rstrip(".:")):
                    walk(child, title or heading)
            elif child.tag == "list":
                for item in child.findall("list-item"):
                    if text := _text(item, floats):
                        add(heading, f"- {text}")
            elif child.tag in _SKIP_TAGS:
                continue
            elif child.tag == "p" or child.find("p") is None and child.find("sec") is None:
                add(heading, _text(child, floats))
            else:
                walk(child, heading)

    abstract = root.find("front/article-meta/abstract")
    if abstract is not None:
        for p in abstract.iter("p"):
            add("Abstract", _text(p))
    before = len(lines)
    walk(body, "Main text")
    if len(lines) == before:
        return None
    # Captions and tables go last, so the word limit cuts them before the paper's own text.
    floats += root.findall("floats-group//fig") + root.findall("floats-group//table-wrap")
    size = 0
    for node in floats:
        heading, content = _float_lines(node)
        size += sum(map(len, content))
        if size > MAX_TEXT_CHARS:
            break
        for line in content:
            add(heading, line, "###")
    return "\n".join(lines)
