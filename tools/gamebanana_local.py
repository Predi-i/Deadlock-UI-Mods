"""Use a dedicated browser profile for reviewed and automatic GameBanana publication."""
import argparse
import re
import subprocess
from functools import partial
from pathlib import Path

import requests

from gamebanana_api import GB_BASE, Publisher, publish, signed_in
from gamebanana_auto_css import plan
from mod_releases import ROOT, gh


LOGIN_URL = GB_BASE + "/members/account/login"


class BrowserSession:
    def __init__(self, browser):
        self.browser = browser

    def request(self, method, url, *, timeout, allow_redirects=True, **kwargs):
        from playwright.sync_api import Error

        if not url.startswith(GB_BASE + "/"):
            raise ValueError("The browser publisher can only request GameBanana URLs")
        # Preserve duplicate edit fields and the multipart order used by the uploader.
        prepared = requests.Request(method, url, **kwargs).prepare()
        try:
            response = self.browser.request.fetch(
                prepared.url, method=prepared.method, headers=prepared.headers,
                data=prepared.body, timeout=timeout * 1000, max_retries=0,
                **({} if allow_redirects else {"max_redirects": 0}),
            )
            try:
                result = requests.Response()
                result.status_code = response.status
                result.url = response.url
                result.headers.update(response.headers)
                result.encoding = "utf-8"
                result._content = response.body()
                return result
            finally:
                response.dispose()
        except Error:
            # Playwright errors can include the full request, including headers.
            raise requests.RequestException("Browser request failed") from None


class BrowserPublisher(Publisher):
    signed_out_help = "Run gamebanana_local.py with login and sign in through GameBanana."

    def __init__(self, browser, mod_id):
        super().__init__("", "", mod_id)
        self.session = BrowserSession(browser)

    def authenticate(self):
        """Use the browser's existing session, checked by authenticate_publisher."""


def verify_live_checkout(repository):
    if gh("variable", "get", "GAMEBANANA_PUBLISHER", "--repo", repository,
          "--json", "value", "--jq", ".value").strip() != "local":
        raise RuntimeError("Set the repository variable GAMEBANANA_PUBLISHER to local before applying")
    default_branch = gh("repo", "view", repository, "--json", "defaultBranchRef",
                        "--jq", ".defaultBranchRef.name").strip()
    remote = gh("api", f"repos/{repository}/git/ref/heads/{default_branch}", "--jq", ".object.sha").strip()
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    dirty = subprocess.check_output(["git", "status", "--porcelain", "--untracked-files=all"],
                                    cwd=ROOT, text=True).strip()
    if dirty or head != remote:
        raise RuntimeError("Use a clean checkout of the current GitHub default branch to apply a publication")


def login(browser):
    page = browser.pages[0] if browser.pages else browser.new_page()
    page.goto(LOGIN_URL, wait_until="domcontentloaded")
    publisher = BrowserPublisher(browser, None)
    print("Sign in on GameBanana in the browser window. This command waits up to 5 minutes.", flush=True)
    for _ in range(100):
        if signed_in(publisher):
            print("GameBanana confirmed the browser session.")
            return
        page.wait_for_timeout(3000)
    raise RuntimeError("GameBanana did not confirm the browser session before timeout")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", type=Path, required=True, help="Dedicated Edge profile outside the repository")
    parser.add_argument("--repository", help="GitHub owner/repo")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("login", help="Sign in in a visible browser")
    update = commands.add_parser("update", help="Preview or publish a reviewed mod")
    update.add_argument("--mod", required=True)
    update.add_argument("--version", default="")
    update.add_argument("--note", default="")
    update.add_argument("--note-category", default="Optimization",
                        choices=("Optimization", "Improvement", "Bugfix", "Addition"))
    update.add_argument("--apply", action="store_true")
    commands.add_parser("auto", help="Publish eligible native base CSS changes").add_argument("--apply", action="store_true")
    args = parser.parse_args()
    if args.command != "login" and not re.fullmatch(r"[\w.-]+/[\w.-]+", args.repository or "", re.ASCII):
        parser.error("Specify --repository as owner/repo")
    profile = args.profile.resolve()
    if profile.is_relative_to(ROOT.resolve()):
        parser.error("Choose a dedicated browser profile outside the checkout")

    from playwright.sync_api import Error, sync_playwright

    try:
        if getattr(args, "apply", False):
            verify_live_checkout(args.repository)
        if args.command == "auto":
            tasks = [task for task in plan(args.repository, dispatch_builds=False) if task["publish"]]
            if not tasks:
                print("No native base CSS releases are eligible for local publication.")
                return
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch_persistent_context(
                profile, channel="msedge", headless=args.command != "login",
            )
            try:
                factory = partial(BrowserPublisher, browser)
                if args.command == "login":
                    login(browser)
                elif args.command == "update":
                    publish(args.repository, args.mod, args.version, dry_run=not args.apply,
                            extra_note=args.note, note_cat=args.note_category, publisher_factory=factory)
                else:
                    failed = []
                    for task in tasks:
                        try:
                            publish(args.repository, task["mod"], dry_run=not args.apply, automatic_css=True,
                                    expected_base=task["baseline"], publisher_factory=factory)
                        except (RuntimeError, ValueError) as error:
                            print(f"{task['mod']}: {error}", flush=True)
                            failed.append(task["mod"])
                    if failed:
                        raise RuntimeError("Publication checks failed for " + ", ".join(failed))
            finally:
                browser.close()
    except Error:
        parser.exit(1, "Could not use the dedicated Edge profile. Verify that Edge is installed and the profile is closed.\n")
    except (RuntimeError, ValueError) as error:
        parser.exit(1, str(error) + "\n")


if __name__ == "__main__":
    main()
