"""Write frontend/sample-chats.json, the answers visitors get on the sample files without an API key.

    python samples/make_sample_chats.py

The wording is written here by hand, not by a model, and the page says so. Everything else is
real: queries and charts run through the same tool code as a live answer, and every quote is
checked against the PDF. The output is the same stream of events the API sends.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "backend"))

from pypdf import PdfReader  # noqa: E402

from app import documents  # noqa: E402
from app.assistant import Assistant  # noqa: E402
from app.config import Settings  # noqa: E402

OUT = HERE.parent / "frontend" / "sample-chats.json"


def text(value: str) -> dict[str, Any]:
    return {"text": value}


def cite(page: int, quote: str) -> dict[str, Any]:
    return {"cite": quote, "page": page}


def tool(name: str, **spec: Any) -> dict[str, Any]:
    return {"tool": name, "input": spec}


BY_REGION = {
    "group_by": ["region"],
    "metrics": [{"agg": "sum", "column": "revenue"}],
    "sort": [{"column": "sum_revenue"}],
}
BY_MONTH = {
    "group_by": [{"column": "order_date", "time_unit": "month"}],
    "metrics": [{"agg": "sum", "column": "revenue"}],
}
BY_CHANNEL = {
    "group_by": ["channel"],
    "metrics": [
        {"agg": "mean", "column": "revenue", "alias": "average_order"},
        {"agg": "count", "alias": "orders"},
        {"agg": "sum", "column": "revenue", "alias": "revenue"},
    ],
    "sort": [{"column": "average_order"}],
}
BY_PRODUCT = {
    "group_by": ["product"],
    "metrics": [{"agg": "sum", "column": "units"}, {"agg": "sum", "column": "revenue"}],
    "sort": [{"column": "sum_revenue"}],
}

CHATS: dict[str, tuple[str, list[tuple[str, list[dict[str, Any]]]]]] = {
    "sales": (
        "brightline-sales-2025.csv",
        [
            (
                "Which region brings in the most revenue?",
                [
                    tool("query_data", **BY_REGION),
                    tool("chart_data", chart_type="bar", title="Revenue by region, 2025", query=BY_REGION),
                    text(
                        "**Cairo** brings in the most: **$89,597**, or 37.1% of the year's $241,820.\n\n"
                        "Giza ($60,036) and Alexandria ($57,731) are close together in the middle. "
                        "Mansoura is the smallest at $34,456."
                    ),
                ],
            ),
            (
                "Chart monthly revenue over the year",
                [
                    tool("chart_data", chart_type="line", title="Revenue by month, 2025", query=BY_MONTH),
                    text(
                        "**December was the peak at $37,698**, more than twice January's $16,080.\n\n"
                        "Revenue held at about $16,000 a month until a bump in May ($21,439), dropped to its "
                        "low in July ($14,497), then climbed from August with a dip in November."
                    ),
                ],
            ),
            (
                "How does average order value differ by channel?",
                [
                    tool("query_data", **BY_CHANNEL),
                    tool(
                        "chart_data",
                        chart_type="bar",
                        title="Average order value by channel",
                        query=BY_CHANNEL,
                        y=["average_order"],
                    ),
                    text(
                        "**Wholesale orders are about five times larger.** They average $300, against $63 online "
                        "and $59 in store.\n\n"
                        "So wholesale brings in 49% of revenue from only 397 of the 2,400 orders."
                    ),
                ],
            ),
            (
                "Is there a relationship between units and revenue?",
                [
                    tool("chart_data", chart_type="scatter", title="Units and revenue per order", x="units", y=["revenue"]),
                    tool("query_data", **BY_PRODUCT),
                    text(
                        "**Yes, but the product matters as much as the quantity.** The points fan out into "
                        "separate lines, one for each price, because revenue is units times unit price.\n\n"
                        "Oat Latte Cans sold 3,213 units for far less money than 502 Burr Grinders. "
                        "The chart shows the first 1,000 orders; the table covers all of them."
                    ),
                ],
            ),
        ],
    ),
    "report": (
        "brightline-annual-report-2025.pdf",
        [
            (
                "Summarize this report in five bullet points",
                [
                    text("- **Growth:** revenue reached $241,820, and every quarter beat the one before."),
                    cite(1, "Total revenue reached $241,820, with every quarter ahead of the one before it."),
                    text(
                        "\n- **What changed:** a store in Mansoura, a wholesale ordering portal and a redesigned "
                        "Oat Latte Can."
                    ),
                    cite(1, "We opened our Mansoura store in March"),
                    text("\n- **Service:** average delivery time fell from 3.4 days to 2.6."),
                    cite(2, "Average delivery time fell from 3.4 days in Q1 to 2.6 days in Q4"),
                    text("\n- **Risks:** coffee prices, and how much of the business depends on Cairo."),
                    cite(2, "Green coffee prices rose 18% during the year and remain our largest cost risk."),
                    text("\n- **Team:** 46 people, up from 31."),
                    cite(2, "We ended the year with 46 employees, up from 31"),
                ],
            ),
            (
                "What are the main risks?",
                [
                    text("The report names two:\n\n- **Coffee prices.** Green coffee rose 18% and is the largest cost risk."),
                    cite(2, "Green coffee prices rose 18% during the year and remain our largest cost risk."),
                    text(" About a third of next year's beans are already on fixed-price contracts."),
                    cite(2, "We hedge about a third of next year's bean purchases with fixed-price contracts."),
                    text("\n- **Reliance on Cairo.** It's the biggest region, so a slowdown there would hurt most."),
                    cite(2, "Cairo accounts for the largest share of revenue"),
                ],
            ),
            (
                "Chart revenue by quarter",
                [
                    tool(
                        "plot_values",
                        chart_type="bar",
                        title="Revenue by quarter, 2025",
                        labels=["Q1", "Q2", "Q3", "Q4"],
                        series=[{"name": "Revenue ($)", "values": [47982, 54803, 56052, 82984]}],
                    ),
                    text("**Every quarter grew, and Q4 stands out at $82,984**, 34.3% of the year's revenue."),
                    cite(1, "Q4 2025 $82,984 34.3%"),
                ],
            ),
            (
                "What are the plans for next year?",
                [
                    text("For 2026, Brightline plans to:\n\n- open a second store in Cairo\n- bring online orders to half of revenue"),
                    cite(1, "open a second Cairo store, bring online orders to half of revenue"),
                    text("\n- cut delivery outside Cairo to two days"),
                    cite(1, "cut delivery times outside Cairo to two days"),
                    text("\n- stop using single-use cups in stores by the end of June"),
                    cite(1, "replace single-use cups in all stores by the end of the second quarter"),
                ],
            ),
        ],
    ),
}


def build() -> dict[str, dict[str, list[dict[str, Any]]]]:
    settings = Settings()
    runner = Assistant(None, settings)
    out: dict[str, dict[str, list[dict[str, Any]]]] = {}
    for name, (filename, chats) in CHATS.items():
        doc = documents.load(
            filename,
            (HERE / filename).read_bytes(),
            max_bytes=settings.max_upload_mb * 1024 * 1024,
            max_pages=settings.max_pdf_pages,
            max_rows=settings.max_csv_rows,
        )
        pages = [" ".join(p.extract_text().split()) for p in PdfReader(HERE / filename).pages] if doc.pdf_bytes else []
        out[name] = {}
        for question, steps in chats:
            events: list[dict[str, Any]] = []
            for step in steps:
                if "text" in step:
                    events.append({"type": "text", "text": step["text"]})
                elif "cite" in step:
                    if step["cite"] not in pages[step["page"] - 1]:
                        raise SystemExit(f"Not on page {step['page']}: {step['cite']!r}")
                    events.append({"type": "citation", "quote": step["cite"], "pages": [step["page"]] * 2})
                else:
                    shown, result = runner._run_tool(doc, step["tool"], step["input"])
                    if result.get("is_error"):
                        raise SystemExit(f"{question}: {result['content']}")
                    events.extend(shown)
            out[name][question] = events
    return out


def render() -> str:
    return json.dumps(build(), ensure_ascii=False, separators=(",", ":"), default=str) + "\n"


if __name__ == "__main__":
    OUT.write_text(render(), encoding="utf-8")
    print(f"Wrote {OUT.relative_to(HERE.parent)}")
