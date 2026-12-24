"""Drive the real page in a browser against the scripted Claude fake.

Needs Playwright and a Chromium (`playwright install chromium`, or set
CHROMIUM_PATH). Without Playwright these tests are skipped.
"""

from __future__ import annotations

import os
import re
import threading
from collections.abc import Iterator

import pytest
import uvicorn

from app.config import Settings
from app.main import create_app

from .conftest import SAMPLES, FakeClient, text, tool_use

sync_api = pytest.importorskip("playwright.sync_api")
expect = sync_api.expect

BY_REGION = {
    "group_by": [{"column": "region"}],
    "metrics": [{"agg": "sum", "column": "revenue"}],
    "sort": [{"column": "sum_revenue"}],
}


class Site:
    """The app on a free port. Each test scripts what Claude answers next."""

    def __init__(self) -> None:
        self.claude = FakeClient([])
        app = create_app(Settings(), client_factory=lambda key: self.claude)
        self.server = uvicorn.Server(uvicorn.Config(app, port=0, log_level="error"))
        self.thread = threading.Thread(target=self.server.run, daemon=True)

    def script(self, *rounds) -> None:
        self.claude.messages.script = list(rounds)

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.server.servers[0].sockets[0].getsockname()[1]}"


@pytest.fixture(scope="module")
def site() -> Iterator[Site]:
    site = Site()
    site.thread.start()
    while not site.server.started:
        assert site.thread.is_alive(), "the server didn't start"
        site.thread.join(0.05)
    yield site
    site.server.should_exit = True
    site.thread.join(5)


@pytest.fixture(scope="module")
def browser():
    with sync_api.sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        yield browser
        browser.close()


@pytest.fixture(params=[(1280, 800), (390, 844)], ids=["desktop", "phone"])
def page(browser, site, request):
    width, height = request.param
    context = browser.new_context(viewport={"width": width, "height": height}, reduced_motion="reduce")
    page = context.new_page()
    problems: list[str] = []
    page.on("pageerror", lambda e: problems.append(str(e)))
    page.on("console", lambda m: problems.append(m.text) if m.type == "error" and "400" not in m.text else None)
    page.goto(site.url)
    page.get_by_role("button", name="Explore the demo").click()
    yield page
    assert problems == []
    assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
    context.close()


def open_sample(page, name: str = "sample sales data", key: str = "sk-ant-test-1234") -> None:
    page.get_by_role("button", name=name).click()
    page.get_by_label("Add an API key to start asking").fill(key)
    page.get_by_role("button", name="Save key").click()


def test_notice_shows_once_per_session(page):
    notice = page.get_by_role("dialog", name="This is a portfolio project")
    expect(notice).to_be_hidden()
    page.reload()
    page.wait_for_timeout(900)
    expect(notice).to_be_hidden()
    expect(page.get_by_text("A portfolio project by")).to_be_visible()


def test_examples_work_without_a_key(page):
    page.get_by_role("button", name="How big is the team?").click()
    expect(page.locator("#slip-a")).to_contain_text("46 people")
    expect(page.locator("#slip-page")).to_have_text("Page 2")
    page.get_by_role("button", name="Which channel has the biggest orders?").click()
    expect(page.locator("#bars svg")).to_have_attribute("aria-label", re.compile(r"Wholesale \$300"))


def test_csv_question_shows_text_table_and_chart(page, site):
    site.script(
        (
            [
                text("Checking."),
                tool_use("query_data", BY_REGION),
                tool_use("chart_data", {"chart_type": "bar", "title": "By region", "query": BY_REGION}, id="toolu_2"),
            ],
            "tool_use",
        ),
        ([text("**Cairo** leads. ![x](https://evil.example/leak.png)")], "end_turn"),
    )
    open_sample(page)
    page.get_by_role("button", name="Which region brings in the most revenue?").click()
    answer = page.locator(".answer")
    expect(answer.locator("strong")).to_have_text("Cairo")
    expect(answer.locator("p")).to_have_count(2)  # text before and after the tool call stays apart
    expect(answer.locator("img")).to_have_count(0)
    expect(page.get_by_role("img", name="Chart: By region")).to_be_visible()
    page.get_by_text("Data used (4 rows)").click()
    expect(page.locator(".data[open] tbody tr").first).to_contain_text("89,597.31")


def test_pdf_answer_lists_its_pages(page, site):
    cite = {"cited_text": "Green coffee prices rose 18%", "start_page_number": 2, "end_page_number": 3}
    site.script(([text("Coffee prices.", [cite, cite])], "end_turn"))
    open_sample(page, "sample annual report")
    page.get_by_role("button", name="What are the main risks?").click()
    sources = page.get_by_role("region", name="Sources").get_by_role("listitem")
    expect(sources).to_have_count(1)
    expect(sources).to_contain_text("Page 2")


def test_question_waits_while_a_key_is_missing(page):
    page.get_by_role("button", name="sample sales data").click()
    page.get_by_label("Your question").fill("How many orders?")
    page.get_by_role("button", name="Ask", exact=True).click()
    expect(page.locator("#key-status")).to_contain_text("Add your API key first")
    expect(page.get_by_label("Your question")).to_have_value("How many orders?")


def test_failed_question_goes_back_in_the_box(page, site):
    site.script(([text("")], "refusal"))
    open_sample(page)
    page.get_by_label("Your question").fill("Something odd")
    page.get_by_role("button", name="Ask", exact=True).click()
    expect(page.get_by_role("alert")).to_contain_text("declined")
    expect(page.get_by_label("Your question")).to_have_value("Something odd")


def test_leaving_mid_answer_starts_clean(page, site):
    release = threading.Event()
    stream = site.claude.messages.stream

    def held(**params):
        release.wait(10)
        return stream(**params)

    site.script(([text("Too late.")], "end_turn"), ([text("Fresh answer.")], "end_turn"))
    site.claude.messages.stream = held
    try:
        open_sample(page)
        page.get_by_role("button", name="Which region brings in the most revenue?").click()
        expect(page.locator(".working-line")).to_be_visible()
        page.get_by_role("button", name="New chat").click()
        expect(page.locator(".entry")).to_have_count(0)
        release.set()
        page.wait_for_timeout(300)
        expect(page.locator(".entry")).to_have_count(0)
        expect(page.get_by_role("button", name="Ask", exact=True)).to_be_enabled()
    finally:
        release.set()
        site.claude.messages.stream = stream


def test_same_file_can_be_chosen_again_after_an_error(page, tmp_path):
    bad = tmp_path / "bad.pdf"
    bad.write_bytes(b"not a pdf")
    for _ in range(2):
        page.locator("#file-input").set_input_files(bad)
        expect(page.locator("#upload-status")).to_contain_text("doesn't look like a PDF")
    page.locator("#file-input").set_input_files(SAMPLES / "brightline-sales-2025.csv")
    expect(page.get_by_role("heading", name="brightline-sales-2025.csv")).to_be_visible()
