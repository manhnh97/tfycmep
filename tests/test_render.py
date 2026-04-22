from __future__ import annotations

import unittest

from tfycmep.render import build_reply, extract_custom_emoji, split_reply


class RenderTests(unittest.TestCase):
    def test_build_reply_wraps_custom_emoji(self) -> None:
        text = "Hi 😀"
        entities = [
            {
                "type": "custom_emoji",
                "offset": 3,
                "length": 2,
                "custom_emoji_id": "1234567890",
            }
        ]

        reply = build_reply(text, entities)

        self.assertEqual(reply, 'Hi <tg-emoji emoji-id="1234567890">😀</tg-emoji>')

    def test_build_reply_handles_nested_entities(self) -> None:
        text = "abcd"
        entities = [
            {"type": "bold", "offset": 0, "length": 4},
            {"type": "italic", "offset": 1, "length": 2},
        ]

        reply = build_reply(text, entities)

        self.assertEqual(reply, "<strong>a<em>bc</em>d</strong>")

    def test_extract_custom_emoji_returns_occurrence(self) -> None:
        text = "Hi 😀"
        entities = [
            {
                "type": "custom_emoji",
                "offset": 3,
                "length": 2,
                "custom_emoji_id": "1234567890",
            }
        ]

        custom_emoji = extract_custom_emoji(text, entities)

        self.assertEqual(len(custom_emoji), 1)
        self.assertEqual(custom_emoji[0].custom_emoji_id, "1234567890")
        self.assertEqual(custom_emoji[0].text, "😀")

    def test_split_reply_keeps_short_messages_intact(self) -> None:
        self.assertEqual(split_reply("short"), ["short"])


if __name__ == "__main__":
    unittest.main()
