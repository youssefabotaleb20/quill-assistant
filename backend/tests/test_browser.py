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
    page.get_by_role("button", name="Add a key").click()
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
    page.locator("#messages").get_by_role("button", name="Which region brings in the most revenue?").click()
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


def test_opening_a_file_while_the_example_plays(page):
    page.emulate_media(reduced_motion="no-preference")
    page.reload()
    page.get_by_role("button", name="sample annual report").click()
    expect(page.get_by_role("heading", name="What do you want to know?")).to_be_visible()
    page.wait_for_timeout(1500)  # the page fixture fails on any script error


def test_samples_answer_without_a_key(page, site):
    before = len(site.claude.messages.requests)
    page.get_by_role("button", name="sample sales data").click()
    page.locator("#messages").get_by_role("button", name="Which region brings in the most revenue?").click()
    expect(page.locator(".prepared")).to_contain_text("Prepared answer")
    expect(page.locator(".answer strong").first).to_have_text("Cairo")
    expect(page.get_by_role("img", name="Chart: Revenue by region, 2025")).to_be_visible()
    more = page.locator(".more-questions button")
    expect(more).to_have_count(3)
    more.first.click()
    expect(page.locator(".entry")).to_have_count(2)
    expect(more).to_have_count(2)
    assert len(site.claude.messages.requests) == before
    # A key starts a real conversation, so the prepared one is cleared away.
    page.get_by_role("button", name="Add a key").click()
    page.get_by_label("Add an API key to start asking").fill("sk-ant-test-1234")
    page.get_by_role("button", name="Save key").click()
    expect(page.locator(".entry")).to_have_count(0)


def test_source_opens_the_page_with_the_passage_marked(page):
    page.get_by_role("button", name="sample annual report").click()
    page.get_by_role("button", name="What are the main risks?").click()
    page.get_by_role("region", name="Sources").get_by_role("button", name="Page 2").first.click()
    viewer = page.get_by_role("dialog", name="Page 2 of 2")
    expect(viewer.get_by_role("img", name=re.compile("Page 2.*Operations"))).to_be_visible()
    expect(page.locator("#viewer-ink path")).not_to_have_count(0)
    expect(page.locator("#viewer-note")).to_be_empty()
    page.get_by_role("button", name="Previous").click()
    expect(page.get_by_role("heading", name="Page 1 of 2")).to_be_visible()
    expect(page.locator("#viewer-ink path")).to_have_count(0)
    page.get_by_role("button", name="Close").click()
    expect(page.locator("#viewer")).to_be_hidden()


def test_every_prepared_quote_can_be_marked(page):
    page.get_by_role("button", name="sample annual report").click()
    chats = page.evaluate("fetch('sample-chats.json').then((r) => r.json())")
    quotes = {(e["pages"][0], e["quote"]) for events in chats["report"].values() for e in events if "quote" in e}
    for number, quote in quotes:
        page.evaluate("([n, q]) => Viewer.open(state.file, [n, n], q)", [number, quote])
        expect(page.locator("#viewer-ink path")).not_to_have_count(0)
        expect(page.locator("#viewer-note")).to_be_empty()


def test_page_numbers_in_the_text_open_the_page(page, site):
    site.script(([text("Coffee prices rose (p. 2), see also (p. 40).")], "end_turn"))
    open_sample(page, "sample annual report")
    page.get_by_role("button", name="What are the main risks?").click()
    page.get_by_role("button", name="p. 2", exact=True).click()
    expect(page.get_by_role("heading", name="Page 2 of 2")).to_be_visible()
    page.get_by_role("button", name="Close").click()
    page.get_by_role("button", name="p. 40", exact=True).click()
    expect(page.locator("#viewer-note")).to_contain_text("only has 2")


def test_stop_keeps_the_question_out_of_the_conversation(page, site):
    release = threading.Event()
    stream = site.claude.messages.stream

    def held(**params):
        release.wait(10)
        return stream(**params)

    site.claude.messages.stream = held
    site.script(([text("Late.")], "end_turn"), ([text("Second answer.")], "end_turn"))
    try:
        open_sample(page)
        page.get_by_label("Your question").fill("First question")
        page.get_by_role("button", name="Ask", exact=True).click()
        page.get_by_role("button", name="Stop", exact=True).click()
        expect(page.locator(".stopped-note")).to_be_visible()
        expect(page.locator(".working-line")).to_have_count(0)
        release.set()
        page.wait_for_timeout(300)
        page.get_by_label("Your question").fill("Second question")
        page.get_by_role("button", name="Ask", exact=True).click()
        expect(page.locator(".answer").last).to_contain_text("answer")
        assert "First question" not in str(site.claude.messages.requests[-1]["messages"])
    finally:
        release.set()
        site.claude.messages.stream = stream


def test_saved_chat_is_one_self_contained_file(page, tmp_path):
    page.get_by_role("button", name="sample sales data").click()
    page.locator("#messages").get_by_role("button", name="Which region brings in the most revenue?").click()
    with page.expect_download() as download:
        page.get_by_role("button", name="Save this chat").click()
    assert download.value.suggested_filename == "quill-brightline-sales-2025.html"
    saved = download.value.path().read_text(encoding="utf-8")
    assert 'src="data:image/png;base64,' in saved and "89,597.31" in saved and "Prepared answer" in saved
    assert "<button" not in saved and "<script" not in saved and "<canvas" not in saved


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
        page.locator("#messages").get_by_role("button", name="Which region brings in the most revenue?").click()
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
