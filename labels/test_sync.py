"""sync.py 的單元測試，只測定義檔解析與規劃，不呼叫 GitHub。

執行：python -m unittest discover -s labels
"""

import json
import unittest
from pathlib import Path

import sync

DEFINITION = sync.Definition(
    active=(
        sync.ActiveLabel("bug", "d73a4a", "Something isn't working"),
        sync.ActiveLabel("enhancement", "a2eeef", "New feature or request", ("type:feature",)),
    ),
    retired=(
        sync.RetiredLabel("議題類別::技術議題", "issue-type", "Task"),
        sync.RetiredLabel("變更類型:docs", "delete"),
    ),
)


def label(name, color="ededed", description=""):
    return {"name": name, "color": color, "description": description}


def issue(number, type_name=None):
    return {"number": number, "type": {"name": type_name} if type_name else None}


def pr(number):
    return {"number": number, "pull_request": {}}


def plan(existing, items=None, remove=False):
    items = items or {}
    return sync.plan_repo("o/r", DEFINITION, existing, lambda name: items.get(name, []), remove)


def kinds(result):
    return [(action.kind, action.label) for action in result.actions]


class DefinitionTest(unittest.TestCase):
    def test_repository_definition_is_valid(self):
        definition = sync.load_definition(Path(__file__).with_name("labels.json"))
        self.assertEqual(len(definition.active), 10)
        self.assertEqual(len(definition.retired), 17)

    def test_duplicate_names_are_rejected(self):
        data = {
            "labels": [
                {"name": "bug", "status": "active", "color": "ffffff", "description": ""},
                {"name": "BUG", "status": "retired", "conversion": "delete"},
            ]
        }
        with self.assertRaises(sync.DefinitionError):
            sync.parse_definition(data)

    def test_issue_type_conversion_requires_type(self):
        data = {"labels": [{"name": "x", "status": "retired", "conversion": "issue-type"}]}
        with self.assertRaises(sync.DefinitionError):
            sync.parse_definition(data)

    def test_schema_is_json(self):
        json.loads(Path(__file__).with_name("labels.schema.json").read_text(encoding="utf-8"))


class PlanTest(unittest.TestCase):
    def test_creates_missing_labels(self):
        self.assertEqual(kinds(plan([])), [("create", "bug"), ("create", "enhancement")])

    def test_matching_labels_have_no_diff(self):
        existing = [
            label("bug", "D73A4A", "Something isn't working"),
            label("enhancement", "a2eeef", "New feature or request"),
        ]
        self.assertEqual(kinds(plan(existing)), [])

    def test_updates_color_and_description(self):
        existing = [label("bug"), label("enhancement", "a2eeef", "New feature or request")]
        self.assertEqual(kinds(plan(existing)), [("update", "bug")])

    def test_renames_alias(self):
        existing = [label("bug", "d73a4a", "Something isn't working"), label("type:feature")]
        result = plan(existing, {"type:feature": [issue(1), pr(2)]})
        self.assertEqual(kinds(result), [("rename", "type:feature")])
        self.assertEqual(result.actions[0].new_name, "enhancement")

    def test_alias_and_name_both_present_is_conflict(self):
        existing = [
            label("bug", "d73a4a", "Something isn't working"),
            label("enhancement", "a2eeef", "New feature or request"),
            label("type:feature"),
        ]
        self.assertEqual(kinds(plan(existing)), [("conflict", "type:feature")])

    def test_retired_labels_are_skipped_without_remove(self):
        existing = [label("bug", "d73a4a", "Something isn't working"), label("變更類型:docs")]
        result = plan(existing)
        self.assertIn(("skip", "變更類型:docs"), kinds(result))
        self.assertNotIn("delete", [action.kind for action in result.actions])

    def test_issue_type_conversion_keeps_existing_types_and_ignores_prs(self):
        existing = [label("議題類別::技術議題")]
        items = {"議題類別::技術議題": [issue(3), issue(1, "Bug"), pr(2), issue(5)]}
        result = plan(existing, items, remove=True)
        set_type = result.of("set-type")
        self.assertEqual([action.number for action in set_type], [3, 5])
        self.assertEqual({action.issue_type for action in set_type}, {"Task"})
        self.assertEqual(result.of("delete")[0].label, "議題類別::技術議題")

    def test_labels_outside_definition_are_untouched(self):
        existing = [label("dependencies"), label("javascript"), label("type:chore")]
        result = plan(existing, remove=True)
        touched = {action.label for action in result.actions}
        self.assertFalse(touched & {"dependencies", "javascript", "type:chore"})


if __name__ == "__main__":
    unittest.main()
