#!/usr/bin/env python3
"""
Parser cho 69shuba.com, viết cho app dịch truyện Trung-Việt.

Site này không có JSON API cho dữ liệu truyện/chương: mọi thứ là HTML
server-render sẵn, GET công khai, không cần đăng nhập. Nhưng site đứng
sau Cloudflare: trình duyệt thật vào thẳng, còn Python thuần (urllib)
bị trả 403 kèm trang challenge "Just a moment..." (kiểm chứng
17/12/2026, header Cf-Mitigated: challenge) vì không chạy được JS
challenge và TLS fingerprint không giống Chrome. fetch_html() xử lý
theo thứ tự: dùng curl_cffi giả lập Chrome nếu đã cài
(`pip install curl_cffi`), không thì urllib; có thể kèm cookie
cf_clearance lấy từ Chrome thật qua biến môi trường SHUBA69_COOKIE
(kèm SHUBA69_USER_AGENT đúng UA của Chrome đó). Nếu vẫn bị challenge
thì phải fetch bằng browser thật (Playwright profile persistent).
Ba pattern duy nhất cần dùng:

    Thông tin truyện : GET /book/{book_id}.htm
    Danh sách chương : GET /book/{book_id}/          (1 trang, không phân trang)
    Nội dung chương  : GET /txt/{book_id}/{chapter_id}

Lưu ý đã kiểm chứng trên https://www.69shuba.com/book/90442.htm:
- chapter_id là số opaque, không liên tục -> bắt buộc parse từ mục lục.
- Chương cuối có thể bị trùng trong mục lục -> code tự dedupe.
- Metadata "章节数" trên trang truyện không đáng tin (lệch với mục lục).
- Thân chương có iframe quảng cáo chèn giữa -> code tự strip.
- Link lẫn lộn absolute/relative -> code tự urljoin.

Mặc định chỉ dùng thư viện chuẩn; curl_cffi là tùy chọn để qua Cloudflare.

Dùng như thư viện:

    from shuba69_parser import fetch_book, fetch_chapter_list, fetch_chapter

    book = fetch_book(90442)                 # metadata + danh sách chương
    chapter = fetch_chapter(90442, book["chapters"][0]["chapter_id"])
    print(book["title"], len(book["chapters"]))
    print(chapter["title"], chapter["text"][:200])

Dùng từ dòng lệnh:

    python3 shuba69_parser.py 90442 --out book.json
    python3 shuba69_parser.py 90442 --chapter 40755363

Nếu app dịch là frontend thuần (chạy trong trình duyệt), đừng gọi thẳng
69shuba từ browser: gần như chắc chắn dính CORS. Chạy parser này ở
backend/proxy rồi trả JSON cho frontend.
"""

from __future__ import annotations

import argparse
import http.client
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from collections.abc import Iterable
from html.parser import HTMLParser
from typing import NotRequired, Optional, TypedDict
from urllib.parse import unquote, urljoin, urlparse

BASE_URL = "https://www.69shuba.com"
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"
)

# ---------------------------------------------------------------------------
# Mini DOM (đủ dùng để parse, tránh phụ thuộc BeautifulSoup)
# ---------------------------------------------------------------------------

VOID_TAGS = {
    "area", "base", "br", "col", "embed", "hr", "img", "input",
    "link", "meta", "param", "source", "track", "wbr",
}
SKIP_TEXT_TAGS = {"script", "style", "iframe", "noscript", "svg"}


class ShubaChapterLink(TypedDict):
    index: int
    chapter_id: str
    title: str
    url: str


class ShubaBookInfo(TypedDict):
    book_id: str
    title: str
    author: str
    category: str
    tags: list[str]
    cover: str
    word_count: str
    status: str
    updated: str
    chapter_count_meta: int | None
    synopsis: str
    url: str
    directory_url: str
    chapters: NotRequired[list[ShubaChapterLink]]


class ShubaChapter(TypedDict):
    book_id: str
    chapter_id: str
    title: str
    paragraphs: list[str]
    text: str
    prev_chapter_id: str | None
    next_chapter_id: str | None
    url: str


class Node:
    __slots__ = ("tag", "attrs", "children", "parent")

    def __init__(self, tag: str, attrs: dict[str, str], parent: Optional[Node] = None) -> None:
        self.tag = tag
        self.attrs = attrs
        self.children: list[Node | str] = []
        self.parent = parent

    def text(self) -> str:
        """Toàn bộ text bên dưới node, đã bỏ script/style/iframe và chuẩn hoá khoảng trắng."""
        parts: list[str] = []

        def walk(node: Node) -> None:
            if node.tag in SKIP_TEXT_TAGS:
                return
            for child in node.children:
                if isinstance(child, str):
                    parts.append(child)
                else:
                    walk(child)

        walk(self)
        return normalize_space(" ".join(parts))

    def find_all(self, tag: Optional[str] = None) -> Iterable[Node]:
        for child in self.children:
            if isinstance(child, Node):
                if tag is None or child.tag == tag:
                    yield child
                yield from child.find_all(tag)


class _DOMBuilder(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.root = Node("document", {})
        self._stack = [self.root]

    def handle_starttag(self, tag: str, attrs: list[tuple[str, Optional[str]]]) -> None:
        node = Node(tag, {k: (v or "") for k, v in attrs}, self._stack[-1])
        self._stack[-1].children.append(node)
        if tag not in VOID_TAGS:
            self._stack.append(node)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, Optional[str]]]) -> None:
        node = Node(tag, {k: (v or "") for k, v in attrs}, self._stack[-1])
        self._stack[-1].children.append(node)

    def handle_endtag(self, tag: str) -> None:
        # HTML ngoài đời hay thiếu thẻ đóng: lùi stack tới thẻ khớp gần nhất.
        for i in range(len(self._stack) - 1, 0, -1):
            if self._stack[i].tag == tag:
                del self._stack[i:]
                return

    def handle_data(self, data: str) -> None:
        if data.strip():
            self._stack[-1].children.append(data)


def parse_dom(html: str) -> Node:
    builder = _DOMBuilder()
    builder.feed(html)
    builder.close()
    return builder.root


def normalize_space(text: str) -> str:
    return re.sub(r"[\s\u3000\xa0]+", " ", text).strip()


def links(root: Node, base_url: str) -> list[dict[str, str]]:
    """Mọi thẻ <a> kèm href đã resolve thành URL tuyệt đối."""
    out: list[dict[str, str]] = []
    for a in root.find_all("a"):
        href = a.attrs.get("href", "").strip()
        if not href or href.startswith(("javascript:", "#", "mailto:")):
            continue
        out.append({"href": urljoin(base_url, href), "text": a.text()})
    return out


# ---------------------------------------------------------------------------
# Tải trang
# ---------------------------------------------------------------------------

def decode_html(raw: bytes, content_type: str = "") -> str:
    """Giải mã theo charset header/meta, fallback UTF-8 rồi GB18030 (site Trung cũ)."""
    candidates: list[str] = []
    m = re.search(r"charset=([\w-]+)", content_type, re.I)
    if m:
        candidates.append(m.group(1))
    m = re.search(rb'charset=["\']?([\w-]+)', raw[:4096], re.I)
    if m:
        candidates.append(m.group(1).decode("ascii", "ignore"))
    candidates += ["utf-8", "gb18030"]

    seen: set[str] = set()
    for enc in candidates:
        enc = enc.lower().replace("gbk", "gb18030").replace("gb2312", "gb18030")
        if enc in seen:
            continue
        seen.add(enc)
        try:
            return raw.decode(enc)
        except (UnicodeDecodeError, LookupError):
            continue
    return raw.decode("utf-8", errors="replace")


class CloudflareChallengeError(RuntimeError):
    """69shuba trả trang challenge của Cloudflare thay vì nội dung thật."""


_CF_HINT = (
    "Bị Cloudflare challenge (403 'Just a moment...'), không phải CORS. "
    "Thử theo thứ tự: 1) pip install curl_cffi rồi chạy lại; "
    "2) mở 69shuba bằng Chrome thật, copy cookie cf_clearance vào biến "
    "môi trường SHUBA69_COOKIE kèm SHUBA69_USER_AGENT đúng UA của Chrome đó "
    "(cookie hết hạn sau một thời gian, phải lấy lại); "
    "3) fetch bằng browser thật (Playwright profile persistent) rồi đưa "
    "HTML cho các hàm parse_*_html."
)


def _is_cf_challenge(mitigated: str | None, body: bytes) -> bool:
    mitigated = mitigated or ""
    if "challenge" in mitigated.lower():
        return True
    head = body[:4096].lower()
    return b"just a moment" in head and b"challenges.cloudflare.com" in body.lower()


def fetch_html(url: str, timeout: float = 20.0) -> str:
    """GET một trang 69shuba, trả HTML đã giải mã.

    Ưu tiên curl_cffi (giả lập TLS/HTTP2 của Chrome) nếu đã cài, vì
    urllib thuần bị Cloudflare challenge 403. Đặt SHUBA69_COOKIE=
    "cf_clearance=..." (lấy từ Chrome thật) và SHUBA69_USER_AGENT để
    tái dùng phiên đã qua challenge; cookie gắn với IP + UA nên hai
    giá trị phải khớp trình duyệt đã lấy cookie.
    """
    env_ua = os.environ.get("SHUBA69_USER_AGENT", "").strip()
    cookie = os.environ.get("SHUBA69_COOKIE", "").strip()
    headers = {
        "Accept": (
            "text/html,application/xhtml+xml,application/xml;q=0.9,"
            "image/avif,image/webp,*/*;q=0.8"
        ),
        "Accept-Language": "zh-CN,zh;q=0.9",
        "Referer": BASE_URL + "/",
    }
    if cookie:
        headers["Cookie"] = cookie

    try:
        from curl_cffi import requests as cffi_requests
    except ImportError:
        cffi_requests = None

    if cffi_requests is not None:
        # Không ghi đè UA trừ khi tái dùng cf_clearance: UA phải khớp
        # fingerprint mà curl_cffi giả lập, lệch nhau dễ bị challenge lại.
        if env_ua:
            headers["User-Agent"] = env_ua
        # Thử vài fingerprint Chrome: bản mới nhất có khi bị Cloudflare
        # cắt kết nối thẳng (curl 56) trong khi bản cũ hơn chỉ bị
        # challenge, và ngược lại tuỳ IP. Kiểm chứng 17/12/2026 từ IP
        # datacenter: "chrome"/"chrome124" bị cắt kết nối, "chrome120"
        # nhận trang challenge. IP nhà có thể qua ở một trong các bản.
        last_error: Optional[Exception] = None
        saw_challenge = False
        for impersonate in ("chrome", "chrome124", "chrome120"):
            try:
                response = cffi_requests.get(
                    url, headers=headers, impersonate=impersonate,
                    timeout=timeout,
                )
            except Exception as exc:  # kết nối bị cắt, timeout, DNS...
                last_error = exc
                continue
            if _is_cf_challenge(response.headers.get("Cf-Mitigated"), response.content):
                saw_challenge = True
                continue
            if response.status_code >= 400:
                raise RuntimeError(
                    f"GET {url} -> HTTP {response.status_code}"
                )
            return decode_html(
                response.content, response.headers.get("Content-Type", "")
            )
        if saw_challenge:
            raise CloudflareChallengeError(_CF_HINT)
        raise RuntimeError(
            f"GET {url} thất bại ở mọi fingerprint Chrome "
            f"(lỗi cuối: {last_error}). " + _CF_HINT
        )

    headers["User-Agent"] = env_ua or USER_AGENT
    request = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return decode_html(
                response.read(), response.headers.get("Content-Type", "")
            )
    except urllib.error.HTTPError as exc:
        try:
            body = exc.read()
        except http.client.IncompleteRead as incomplete:
            body = incomplete.partial
        mitigated = exc.headers.get("Cf-Mitigated")
        if _is_cf_challenge(mitigated, body):
            raise CloudflareChallengeError(_CF_HINT) from None
        raise RuntimeError(f"GET {url} -> HTTP {exc.code}") from None


def extract_book_id(target: str | int) -> str:
    """Nhận book_id thuần số hoặc URL dạng /book/90442.htm, /book/90442/, /txt/90442/..."""
    text = str(target).strip()
    if text.isdigit():
        return text
    m = re.search(r"/(?:book|txt)/(\d+)", text)
    if not m:
        raise ValueError(f"Không rút được book_id từ: {target!r}")
    return m.group(1)


def extract_chapter_ref(target: str) -> tuple[str, str] | None:
    """Lấy book_id và chapter_id từ URL chương thuộc 69shuba."""
    try:
        parsed = urlparse(target.strip())
        hostname = parsed.hostname
    except ValueError:
        return None

    if parsed.scheme.lower() not in ("http", "https") or hostname not in {
        "69shuba.com",
        "www.69shuba.com",
    }:
        return None

    match = re.fullmatch(r"/txt/(\d+)/(\d+)(?:\.htm)?/?", parsed.path)
    if not match:
        return None
    return match.group(1), match.group(2)


# ---------------------------------------------------------------------------
# Parse từng loại trang (hàm thuần trên HTML, test được không cần mạng)
# ---------------------------------------------------------------------------

def parse_book_html(html: str, book_id: str) -> ShubaBookInfo:
    """Metadata từ trang /book/{book_id}.htm (chưa gồm danh sách chương đầy đủ)."""
    page_url = f"{BASE_URL}/book/{book_id}.htm"
    root = parse_dom(html)
    page_links = links(root, page_url)
    full_text = root.text()

    title = ""
    for h1 in root.find_all("h1"):
        title = h1.text()
        if title:
            break

    author = ""
    category = ""
    tags: list[str] = []
    for link in page_links:
        href, text = link["href"], link["text"]
        if not author and "/modules/article/author.php" in href:
            m = re.search(r"[?&]author=([^&]+)", href)
            author = text or (unquote(m.group(1)) if m else "")
        elif not category and re.search(r"/novels/class/\d+", href):
            category = text
        elif "/tag/" in href and text and text not in tags:
            tags.append(text)

    cover = ""
    for img in root.find_all("img"):
        src = urljoin(page_url, img.attrs.get("src", ""))
        if f"/{book_id}s.jpg" in src or (title and img.attrs.get("alt", "").strip() == title):
            cover = src
            break

    word_count = status = updated = ""
    m = re.search(r"(\d+(?:\.\d+)?\s*万字)\s*\|\s*(连载|完结)", full_text)
    if m:
        word_count, status = normalize_space(m.group(1)), m.group(2)
    m = re.search(r"更新[:：]\s*(\d{4}-\d{2}-\d{2})", full_text)
    if m:
        updated = m.group(1)

    # Số chương trong metadata từng lệch với mục lục thật -> chỉ để tham khảo.
    chapter_count_meta = None
    m = re.search(r"章节数[:：]?\s*(\d+)", full_text)
    if m:
        chapter_count_meta = int(m.group(1))

    return {
        "book_id": book_id,
        "title": title,
        "author": author,
        "category": category,
        "tags": tags,
        "cover": cover,
        "word_count": word_count,
        "status": status,
        "updated": updated,
        "chapter_count_meta": chapter_count_meta,
        "synopsis": _guess_synopsis(root),
        "url": page_url,
        "directory_url": f"{BASE_URL}/book/{book_id}/",
    }


def _guess_synopsis(root: Node) -> str:
    """
    Tóm tắt nằm trong block tab 简介 ẩn sẵn trong DOM nhưng class/id không ổn định,
    nên lấy heuristic: block text dài vừa phải, ít link, không phải danh sách chương.
    Không chắc chắn 100% — app nên cho phép sửa tay sau khi import.
    """
    best = ""
    for node in root.find_all():
        if node.tag not in ("div", "section", "article", "p"):
            continue
        if any(child.tag == "div" for child in node.children if isinstance(child, Node)):
            continue  # chỉ xét block lá, tránh lấy cả container trang
        text = node.text()
        if not (30 <= len(text) <= 3000):
            continue
        if len(re.findall(r"第\s*\d+\s*章", text)) >= 2:
            continue
        if any(k in text for k in ("上一章", "下一章", "加入书架", "开始阅读")):
            continue
        link_count = sum(1 for _ in node.find_all("a"))
        if link_count > 2:
            continue
        if len(text) > len(best):
            best = text
    return best


def parse_directory_html(html: str, book_id: str) -> list[ShubaChapterLink]:
    """Danh sách chương đầy đủ từ /book/{book_id}/, đã dedupe, giữ thứ tự gốc."""
    page_url = f"{BASE_URL}/book/{book_id}/"
    root = parse_dom(html)
    pattern = re.compile(rf"/txt/{re.escape(book_id)}/(\d+)(?:\.htm)?(?:[/?#]|$)")

    chapters: list[ShubaChapterLink] = []
    seen: set[str] = set()
    for link in links(root, page_url):
        m = pattern.search(link["href"])
        if not m:
            continue
        chapter_id = m.group(1)
        if chapter_id in seen:  # chương cuối hay bị liệt kê trùng
            continue
        seen.add(chapter_id)
        chapters.append(
            {
                "index": len(chapters) + 1,
                "chapter_id": chapter_id,
                "title": link["text"],
                "url": f"{BASE_URL}/txt/{book_id}/{chapter_id}",
            }
        )
    return chapters


_NAV_TEXTS = {"上一章", "下一章", "目录", "书签", "返回目录", "加入书签"}


def parse_chapter_html(html: str, book_id: str, chapter_id: str) -> ShubaChapter:
    """Nội dung 1 chương từ /txt/{book_id}/{chapter_id}, đã strip quảng cáo."""
    page_url = f"{BASE_URL}/txt/{book_id}/{chapter_id}"
    root = parse_dom(html)

    title = ""
    for h1 in root.find_all("h1"):
        title = h1.text()
        if title:
            break

    prev_url = next_url = ""
    for link in links(root, page_url):
        if link["text"] == "上一章":
            prev_url = link["href"]
        elif link["text"] == "下一章":
            next_url = link["href"]

    def chapter_id_of(url: str) -> Optional[str]:
        m = re.search(rf"/txt/{re.escape(book_id)}/(\d+)", url)
        return m.group(1) if m else None

    paragraphs: list[str] = []
    for p in root.find_all("p"):
        text = p.text()
        text = re.sub(r"[（(]本章完[）)]\s*$", "", text).strip()
        if len(text) < 2 or text == title or text in _NAV_TEXTS:
            continue
        if re.match(r"\d{4}-\d{2}-\d{2}\s*作者[:：]", text):
            continue  # dòng meta ngày/tác giả ngay dưới tiêu đề
        paragraphs.append(text)

    if not paragraphs:
        # Fallback: thân chương không bọc <p> thì tách theo dòng text thô.
        lines = [normalize_space(line) for line in root.text().split("。")]
        paragraphs = [
            line + "。" for line in lines
            if len(line) >= 10 and line != title and line not in _NAV_TEXTS
        ]

    return {
        "book_id": book_id,
        "chapter_id": chapter_id,
        "title": title,
        "paragraphs": paragraphs,
        "text": "\n\n".join(paragraphs),
        "prev_chapter_id": chapter_id_of(prev_url),
        "next_chapter_id": chapter_id_of(next_url),
        "url": page_url,
    }


# ---------------------------------------------------------------------------
# API cấp cao: tải + parse
# ---------------------------------------------------------------------------

def fetch_book(target: str | int, *, with_chapters: bool = True) -> ShubaBookInfo:
    """Metadata truyện, kèm danh sách chương đầy đủ (2 GET)."""
    book_id = extract_book_id(target)
    book = parse_book_html(fetch_html(f"{BASE_URL}/book/{book_id}.htm"), book_id)
    if with_chapters:
        book["chapters"] = parse_directory_html(
            fetch_html(f"{BASE_URL}/book/{book_id}/"), book_id
        )
    return book


def fetch_chapter_list(target: str | int) -> list[ShubaChapterLink]:
    book_id = extract_book_id(target)
    return parse_directory_html(fetch_html(f"{BASE_URL}/book/{book_id}/"), book_id)


def fetch_chapter(book_id: str | int, chapter_id: str | int) -> ShubaChapter:
    book_id, chapter_id = str(book_id), str(chapter_id)
    return parse_chapter_html(
        fetch_html(f"{BASE_URL}/txt/{book_id}/{chapter_id}"), book_id, chapter_id
    )


def iter_chapters(
    book_id: str | int,
    chapters: list[ShubaChapterLink],
    *,
    delay: float = 0.8,
) -> Iterable[ShubaChapter]:
    """Tải nội dung từng chương có giãn cách, tránh nện site. delay tính bằng giây."""
    for i, chapter in enumerate(chapters):
        if i:
            time.sleep(delay)
        yield fetch_chapter(book_id, chapter["chapter_id"])


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Parse truyện từ 69shuba.com ra JSON")
    parser.add_argument("target", help="book_id (vd 90442) hoặc URL trang truyện")
    parser.add_argument("--chapter", help="chỉ lấy nội dung 1 chương theo chapter_id")
    parser.add_argument("--out", help="ghi JSON ra file thay vì in ra màn hình")
    args = parser.parse_args(argv)

    book_id = extract_book_id(args.target)
    try:
        if args.chapter:
            result: object = fetch_chapter(book_id, args.chapter)
        else:
            result = fetch_book(book_id)
    except (CloudflareChallengeError, RuntimeError, ValueError) as exc:
        print(f"Lỗi: {exc}", file=sys.stderr)
        return 1

    payload = json.dumps(result, ensure_ascii=False, indent=2)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as fh:
            fh.write(payload + "\n")
        print(f"Đã ghi {args.out}", file=sys.stderr)
    else:
        print(payload)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
