#!/usr/bin/env python3
"""依標籤定義檔，同步組織內各儲存庫的標籤。

預設只試跑，列出差異，不做任何變更；加上 --apply 才會套用。
預設只新增、更新使用中的標籤；加上 --remove 才會處理停用的標籤。
所有 API 都經 `gh api` 呼叫，使用執行者自己的 gh 登入，不讀取、不保存權杖。

用法見本儲存庫的 README。
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterable
from urllib.parse import quote

MIN_PYTHON = (3, 10)
MIN_GH = (2, 40, 0)
DEFAULT_ORG = "TWSilverJ"
DEFAULT_DEFINITION = Path(__file__).with_name("labels.json")

if sys.version_info < MIN_PYTHON:
    sys.exit(f"需要 Python {'.'.join(map(str, MIN_PYTHON))} 以上，目前是 {sys.version.split()[0]}。")


# ---------------------------------------------------------------------------
# 定義檔
# ---------------------------------------------------------------------------


class DefinitionError(Exception):
    """定義檔格式錯誤。"""


@dataclass(frozen=True)
class ActiveLabel:
    name: str
    color: str
    description: str
    aliases: tuple[str, ...] = ()


@dataclass(frozen=True)
class RetiredLabel:
    name: str
    conversion: str  # "issue-type" 或 "delete"
    issue_type: str | None = None


@dataclass(frozen=True)
class Definition:
    active: tuple[ActiveLabel, ...]
    retired: tuple[RetiredLabel, ...]


def key(name: str) -> str:
    """GitHub 的標籤名稱不分大小寫。"""
    return name.casefold()


def load_definition(path: Path) -> Definition:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise DefinitionError(f"無法讀取定義檔 {path}：{error}") from error
    return parse_definition(data)


def parse_definition(data: dict) -> Definition:
    if not isinstance(data, dict) or not isinstance(data.get("labels"), list):
        raise DefinitionError("定義檔必須是包含 labels 陣列的物件。")

    active: list[ActiveLabel] = []
    retired: list[RetiredLabel] = []
    seen: dict[str, str] = {}

    def claim(name: str, owner: str) -> None:
        if not isinstance(name, str) or not name.strip():
            raise DefinitionError(f"{owner}：名稱不可為空。")
        if key(name) in seen:
            raise DefinitionError(f"名稱「{name}」重複（{seen[key(name)]}、{owner}）。")
        seen[key(name)] = owner

    for index, item in enumerate(data["labels"]):
        where = f"labels[{index}]"
        if not isinstance(item, dict):
            raise DefinitionError(f"{where} 必須是物件。")
        name = item.get("name")
        status = item.get("status")
        if status == "active":
            color = str(item.get("color", ""))
            if not re.fullmatch(r"[0-9a-fA-F]{6}", color):
                raise DefinitionError(f"{where}（{name}）：color 必須是 6 位十六進位色碼。")
            description = item.get("description")
            if not isinstance(description, str):
                raise DefinitionError(f"{where}（{name}）：使用中的標籤必須有 description。")
            aliases = item.get("aliases", [])
            if not isinstance(aliases, list):
                raise DefinitionError(f"{where}（{name}）：aliases 必須是陣列。")
            claim(name, where)
            for alias in aliases:
                claim(alias, f"{where} 的別名")
            active.append(ActiveLabel(name, color.lower(), description, tuple(aliases)))
        elif status == "retired":
            conversion = item.get("conversion")
            issue_type = item.get("issueType")
            if conversion == "issue-type":
                if not isinstance(issue_type, str) or not issue_type.strip():
                    raise DefinitionError(f"{where}（{name}）：轉屬性後刪除必須指定 issueType。")
            elif conversion == "delete":
                issue_type = None
            else:
                raise DefinitionError(f"{where}（{name}）：conversion 必須是 issue-type 或 delete。")
            claim(name, where)
            retired.append(RetiredLabel(name, conversion, issue_type))
        else:
            raise DefinitionError(f"{where}（{name}）：status 必須是 active 或 retired。")

    return Definition(tuple(active), tuple(retired))


# ---------------------------------------------------------------------------
# GitHub（經 gh api）
# ---------------------------------------------------------------------------


class GhError(Exception):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


def run_gh(args: list[str]) -> str:
    try:
        result = subprocess.run(
            ["gh", *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
    except FileNotFoundError as error:
        raise GhError("找不到 gh，請先安裝 GitHub CLI 並登入。") from error
    if result.returncode != 0:
        message = (result.stderr or result.stdout).strip()
        match = re.search(r"\(HTTP (\d{3})\)", message)
        raise GhError(message, int(match.group(1)) if match else None)
    return result.stdout


def check_gh_version() -> None:
    output = run_gh(["--version"])
    match = re.search(r"gh version (\d+)\.(\d+)\.(\d+)", output)
    if not match:
        raise GhError(f"無法判斷 gh 的版本：{output.strip()}")
    version = tuple(int(part) for part in match.groups())
    if version < MIN_GH:
        wanted = ".".join(map(str, MIN_GH))
        raise GhError(f"需要 gh {wanted} 以上，目前是 {'.'.join(map(str, version))}。")


class GitHub:
    """只透過 gh api 呼叫 REST API。"""

    def get(self, path: str):
        output = run_gh(["api", "-H", "Accept: application/vnd.github+json", path])
        return json.loads(output) if output.strip() else None

    def get_all(self, path: str) -> list:
        """逐頁讀取，避免 --paginate 在部分環境只回第一頁。"""
        items: list = []
        separator = "&" if "?" in path else "?"
        page = 1
        while True:
            batch = self.get(f"{path}{separator}per_page=100&page={page}")
            if not batch:
                return items
            items.extend(batch)
            if len(batch) < 100:
                return items
            page += 1

    def call(self, method: str, path: str, fields: dict[str, str] | None = None) -> None:
        args = ["api", "-X", method, "-H", "Accept: application/vnd.github+json", path]
        for name, value in (fields or {}).items():
            args += ["-f", f"{name}={value}"]
        run_gh(args)


def label_path(repo: str, name: str) -> str:
    return f"repos/{repo}/labels/{quote(name, safe='')}"


def list_org_repos(github: GitHub, org: str) -> list[str]:
    repos = github.get_all(f"orgs/{org}/repos?type=all")
    return sorted(repo["full_name"] for repo in repos if not repo.get("archived"))


def list_repo_labels(github: GitHub, repo: str) -> list[dict]:
    return github.get_all(f"repos/{repo}/labels")


def list_labeled_items(github: GitHub, repo: str, name: str) -> list[dict]:
    """貼有標籤的議題與 PR，含已關閉。"""
    return github.get_all(f"repos/{repo}/issues?state=all&labels={quote(name, safe='')}")


def list_org_issue_types(github: GitHub, org: str) -> set[str] | None:
    try:
        types = github.get(f"orgs/{org}/issue-types")
    except GhError:
        return None
    return {item["name"] for item in types or []}


# ---------------------------------------------------------------------------
# 規劃
# ---------------------------------------------------------------------------


@dataclass
class Action:
    kind: str  # create / update / rename / set-type / delete / skip / conflict
    label: str
    detail: str = ""
    new_name: str | None = None
    color: str | None = None
    description: str | None = None
    number: int | None = None
    issue_type: str | None = None


@dataclass
class RepoPlan:
    repo: str
    actions: list[Action] = field(default_factory=list)

    def of(self, *kinds: str) -> list[Action]:
        return [action for action in self.actions if action.kind in kinds]

    @property
    def changes(self) -> list[Action]:
        return self.of("create", "update", "rename", "set-type", "delete")


def is_pr(item: dict) -> bool:
    return "pull_request" in item


def count_text(items: list[dict]) -> str:
    prs = sum(1 for item in items if is_pr(item))
    return f"議題 {len(items) - prs}、PR {prs}"


def plan_repo(
    repo: str,
    definition: Definition,
    existing: Iterable[dict],
    labeled_items: Callable[[str], list[dict]],
    remove: bool,
) -> RepoPlan:
    plan = RepoPlan(repo)
    labels = {key(label["name"]): label for label in existing}

    for wanted in definition.active:
        current = labels.get(key(wanted.name))
        present_aliases = [labels[key(alias)] for alias in wanted.aliases if key(alias) in labels]

        if current is not None:
            for alias in present_aliases:
                plan.actions.append(
                    Action(
                        "conflict",
                        alias["name"],
                        f"與「{wanted.name}」同時存在，無法自動合併，請依議題說明手動遷移",
                    )
                )
            changes = []
            if current["name"] != wanted.name:
                changes.append(f"名稱 {current['name']} → {wanted.name}")
            if (current.get("color") or "").lower() != wanted.color:
                changes.append(f"顏色 {current.get('color')} → {wanted.color}")
            if (current.get("description") or "") != wanted.description:
                changes.append("說明")
            if changes:
                plan.actions.append(
                    Action(
                        "update",
                        current["name"],
                        "、".join(changes),
                        new_name=wanted.name,
                        color=wanted.color,
                        description=wanted.description,
                    )
                )
            continue

        if present_aliases:
            source, *others = present_aliases
            plan.actions.append(
                Action(
                    "rename",
                    source["name"],
                    count_text(labeled_items(source["name"])),
                    new_name=wanted.name,
                    color=wanted.color,
                    description=wanted.description,
                )
            )
            for alias in others:
                plan.actions.append(
                    Action(
                        "conflict",
                        alias["name"],
                        f"與「{source['name']}」都是「{wanted.name}」的別名，無法自動合併，請手動遷移",
                    )
                )
            continue

        plan.actions.append(
            Action(
                "create",
                wanted.name,
                color=wanted.color,
                description=wanted.description,
                new_name=wanted.name,
            )
        )

    for old in definition.retired:
        current = labels.get(key(old.name))
        if current is None:
            continue
        items = labeled_items(current["name"])
        if not remove:
            plan.actions.append(
                Action("skip", current["name"], f"停用，{count_text(items)}；加上 --remove 才處理")
            )
            continue

        detail = count_text(items)
        if old.conversion == "issue-type":
            issues = [item for item in items if not is_pr(item)]
            pending = [item for item in issues if not item.get("type")]
            kept = len(issues) - len(pending)
            for item in sorted(pending, key=lambda item: item["number"]):
                plan.actions.append(
                    Action(
                        "set-type",
                        current["name"],
                        f"#{item['number']} → {old.issue_type}",
                        number=item["number"],
                        issue_type=old.issue_type,
                    )
                )
            detail += f"；設定類型 {len(pending)}、已有類型不覆蓋 {kept}"
        plan.actions.append(Action("delete", current["name"], detail))

    return plan


# ---------------------------------------------------------------------------
# 輸出與套用
# ---------------------------------------------------------------------------

KIND_TEXT = {
    "create": "新增",
    "update": "更新",
    "rename": "改名",
    "set-type": "設定類型",
    "delete": "刪除",
    "skip": "略過",
    "conflict": "衝突",
}


def describe(action: Action) -> str:
    text = f"  {KIND_TEXT[action.kind]}　{action.label}"
    if action.kind == "rename":
        text += f" → {action.new_name}"
    if action.detail:
        text += f"（{action.detail}）"
    return text


def print_plan(plan: RepoPlan) -> None:
    print(f"\n== {plan.repo} ==")
    if not plan.actions:
        print("  無差異")
        return
    for action in plan.actions:
        print(describe(action))


def apply_plan(github: GitHub, plan: RepoPlan) -> list[str]:
    """依改名、更新、新增、設定類型、刪除的順序套用。回傳錯誤訊息。"""
    errors: list[str] = []
    failed_type: set[str] = set()
    order = ["rename", "update", "create", "set-type", "delete"]
    for kind in order:
        for action in plan.of(kind):
            if kind == "delete" and key(action.label) in failed_type:
                errors.append(f"{plan.repo}：「{action.label}」有議題設定類型失敗，未刪除。")
                continue
            try:
                if kind in ("rename", "update"):
                    github.call(
                        "PATCH",
                        label_path(plan.repo, action.label),
                        {
                            "new_name": action.new_name or action.label,
                            "color": action.color or "",
                            "description": action.description or "",
                        },
                    )
                elif kind == "create":
                    github.call(
                        "POST",
                        f"repos/{plan.repo}/labels",
                        {
                            "name": action.label,
                            "color": action.color or "",
                            "description": action.description or "",
                        },
                    )
                elif kind == "set-type":
                    github.call(
                        "PATCH",
                        f"repos/{plan.repo}/issues/{action.number}",
                        {"type": action.issue_type or ""},
                    )
                elif kind == "delete":
                    github.call("DELETE", label_path(plan.repo, action.label))
            except GhError as error:
                if kind == "set-type":
                    failed_type.add(key(action.label))
                errors.append(f"{plan.repo}：{KIND_TEXT[kind]}「{action.label}」失敗：{error}")
    return errors


# ---------------------------------------------------------------------------
# 主程式
# ---------------------------------------------------------------------------


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="依標籤定義檔同步各儲存庫的標籤。預設只試跑，不做任何變更。",
    )
    target = parser.add_mutually_exclusive_group()
    target.add_argument(
        "--org",
        default=DEFAULT_ORG,
        help=f"同步組織內所有未封存的儲存庫（預設 {DEFAULT_ORG}）",
    )
    target.add_argument(
        "--repo",
        action="append",
        metavar="OWNER/NAME",
        help="只同步指定的儲存庫，可重複指定",
    )
    parser.add_argument(
        "--definition",
        type=Path,
        default=DEFAULT_DEFINITION,
        help="標籤定義檔（預設為同一資料夾的 labels.json）",
    )
    parser.add_argument(
        "--remove",
        action="store_true",
        help="處理定義檔中標示為停用的標籤：轉屬性後刪除，或直接刪除",
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="正式套用。未加上時只試跑，列出差異",
    )
    return parser.parse_args(argv)


def configure_output() -> None:
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure:
            reconfigure(encoding="utf-8", errors="replace")


def main(argv: list[str] | None = None) -> int:
    configure_output()
    args = parse_args(argv)

    try:
        definition = load_definition(args.definition)
        check_gh_version()
    except (DefinitionError, GhError) as error:
        print(f"錯誤：{error}", file=sys.stderr)
        return 1

    github = GitHub()
    try:
        repos = args.repo or list_org_repos(github, args.org)
    except GhError as error:
        print(f"錯誤：無法取得 {args.org} 的儲存庫：{error}", file=sys.stderr)
        return 1

    mode = "正式套用" if args.apply else "試跑（不做任何變更）"
    scope = "使用中與停用的標籤" if args.remove else "只新增、更新使用中的標籤"
    print(f"模式：{mode}；範圍：{scope}；儲存庫 {len(repos)} 個")

    if args.remove:
        wanted_types = {old.issue_type for old in definition.retired if old.issue_type}
        owners = sorted({repo.split("/")[0] for repo in repos})
        for owner in owners:
            available = list_org_issue_types(github, owner)
            if available is None:
                print(f"注意：無法讀取 {owner} 的議題類型，略過檢查。")
            elif missing := sorted(wanted_types - available):
                print(f"錯誤：{owner} 沒有議題類型 {'、'.join(missing)}。", file=sys.stderr)
                return 1

    errors: list[str] = []
    totals: dict[str, int] = {}
    for repo in repos:
        try:
            plan = plan_repo(
                repo,
                definition,
                list_repo_labels(github, repo),
                lambda name, repo=repo: list_labeled_items(github, repo, name),
                args.remove,
            )
        except GhError as error:
            errors.append(f"{repo}：無法讀取：{error}")
            continue
        print_plan(plan)
        for action in plan.actions:
            totals[action.kind] = totals.get(action.kind, 0) + 1
        if args.apply and plan.changes:
            errors += apply_plan(github, plan)

    summary = "、".join(f"{KIND_TEXT[kind]} {totals[kind]}" for kind in KIND_TEXT if totals.get(kind))
    print(f"\n合計：{summary or '無差異'}")
    if not args.apply and any(totals.get(kind) for kind in ("create", "update", "rename", "set-type", "delete")):
        print("這是試跑結果，確認後加上 --apply 套用。")
    for message in errors:
        print(f"錯誤：{message}", file=sys.stderr)
    if errors:
        return 1
    return 2 if totals.get("conflict") else 0


if __name__ == "__main__":
    sys.exit(main())
