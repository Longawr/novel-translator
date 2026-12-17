import unittest

from app.core.shuba69_parser import (
    extract_book_id,
    extract_chapter_ref,
    parse_book_html,
    parse_chapter_html,
    parse_directory_html,
)
from app.core.url_importer import extract_chapters_from_html


class Shuba69ParserTests(unittest.TestCase):
    def test_extracts_book_id_and_chapter_ref(self) -> None:
        self.assertEqual(extract_book_id("90442"), "90442")
        self.assertEqual(extract_book_id("https://www.69shuba.com/book/90442.htm"), "90442")
        self.assertEqual(extract_book_id("https://www.69shuba.com/txt/90442/40755363"), "90442")
        self.assertEqual(
            extract_chapter_ref("https://www.69shuba.com/txt/90442/40755363"),
            ("90442", "40755363"),
        )
        self.assertEqual(
            extract_chapter_ref("http://69shuba.com/txt/90442/40755363.htm?from=book"),
            ("90442", "40755363"),
        )
        self.assertIsNone(extract_chapter_ref("https://example.com/txt/90442/40755363"))
        self.assertIsNone(extract_chapter_ref("https://www.69shuba.com/book/90442.htm"))

    def test_parses_book_metadata_and_dedupes_directory(self) -> None:
        book_html = """
        <html><body>
          <h1>大道之上</h1>
          <img src="https://cdn.69shuba.com/90442s.jpg" alt="大道之上">
          <a href="/modules/article/author.php?author=%E5%AE%85%E7%8C%AA">宅猪</a>
          <a href="/novels/class/1.htm">玄幻魔法</a>
          <div>120.5万字 | 连载</div>
          <div>更新：2026-03-01</div>
          <div>章节数：300</div>
          <div class="jianjie">陈实站在黄坡村的路口，看着漫天红霞慢慢落入远山之中，心中暗自思索未来的路。</div>
        </body></html>
        """
        info = parse_book_html(book_html, "90442")
        self.assertEqual(info.get("title"), "大道之上")
        self.assertEqual(info.get("author"), "宅猪")
        self.assertEqual(info.get("category"), "玄幻魔法")
        self.assertEqual(info.get("status"), "连载")

        dir_html = """
        <html><body>
          <a href="/txt/90442/40755363">第一章 初始</a>
          <a href="https://www.69shuba.com/txt/90442/40755364">第二章 启程</a>
          <a href="/txt/90442/40755364">第二章 启程</a>
        </body></html>
        """
        chapters = parse_directory_html(dir_html, "90442")
        self.assertEqual(len(chapters), 2)
        self.assertEqual(chapters[0]["chapter_id"], "40755363")
        self.assertEqual(chapters[1]["chapter_id"], "40755364")

    def test_parses_chapter_html_and_integrates_with_url_importer(self) -> None:
        chapter_html = """
        <html><body>
          <h1>第一章 初始</h1>
          <p>2026-03-01 作者：宅猪</p>
          <p>清晨的雾气笼罩着山谷，陈实背着竹篓走上青石小道。</p>
          <iframe>ad</iframe>
          <p>山风吹过松林，远处传来几声清脆的钟鸣。</p>
          <p>他停下脚步，抬头望向山巅古庙的方向。（本章完）</p>
          <a href="/txt/90442/40755362">上一章</a>
          <a href="/txt/90442/40755364">下一章</a>
        </body></html>
        """
        parsed = parse_chapter_html(chapter_html, "90442", "40755363")
        self.assertEqual(parsed["title"], "第一章 初始")
        self.assertEqual(parsed["prev_chapter_id"], "40755362")
        self.assertEqual(parsed["next_chapter_id"], "40755364")
        self.assertNotIn("作者：宅猪", parsed["text"])
        self.assertNotIn("本章完", parsed["text"])
        self.assertIn("陈实背着竹篓", parsed["text"])

        imported = extract_chapters_from_html(
            html_text=chapter_html,
            source_url="https://www.69shuba.com/txt/90442/40755363",
            convert_t2s=False,
        )
        self.assertEqual(len(imported), 1)
        self.assertEqual(imported[0].title_raw, "第一章 初始")
        self.assertEqual(imported[0].display_label, "1")
        self.assertIn("山巅古庙", imported[0].content_raw)

    def test_preserves_short_one_or_two_paragraph_chapter(self) -> None:
        short_html = """
        <html><body>
          <nav>首页 玄幻 推荐榜 完整目录 加入书架</nav>
          <h1>第二章 尾声</h1>
          <p>少年推开木门，发现庭院里早已落满白雪，唯有屋檐下的铜铃还在轻响。</p>
          <p>他没有多言，只把长剑收入鞘中，转身消失在夜色深处。</p>
          <footer>版权声明 联系我们 最新章节更新提示</footer>
        </body></html>
        """
        parsed = parse_chapter_html(short_html, "90442", "40755364")
        self.assertEqual(len(parsed["paragraphs"]), 2)
        self.assertNotIn("首页", parsed["text"])
        self.assertNotIn("版权声明", parsed["text"])


if __name__ == "__main__":
    unittest.main()
