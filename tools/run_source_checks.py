"""Run source-only regressions without the native compiler or VPK filesystem tests."""
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]


def check_panorama_styles():
    # Include new mod files, but leave ignored local experiments out of the gate.
    listed = subprocess.check_output(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--",
         ":(glob)*/panorama/styles/**/*.css"],
        cwd=ROOT, encoding="utf-8",
    )
    files = sorted({file for file in listed.split("\0") if file and (ROOT / file).is_file()})
    subprocess.run(["node", "--test", "tests/panorama/*.test.cjs"], cwd=ROOT, check=True)
    subprocess.run(["node", "tools/check_panorama_styles.cjs", *files], cwd=ROOT, check=True)


def main():
    check_panorama_styles()
    for pattern in ("test_*update*.py", "test_native_review_workflow.py", "test_mod_release_workflow.py",
                    "test_gamebanana_api.py", "test_gamebanana_auto_css.py", "test_hud_dumper_receiver.py"):
        subprocess.run([sys.executable, "-m", "unittest", "discover", "-s", "tools/tests", "-p", pattern],
                       cwd=ROOT, check=True)
    subprocess.run(["node", "tools/tests/runtime_regressions.cjs"], cwd=ROOT, check=True)
    subprocess.run(["node", "Match-History-Cards-Redesign_V2/tests/runtime.cjs"], cwd=ROOT, check=True)
    subprocess.run(["node", "--test", "HUD-Dumper/tests/hud_dumper.test.cjs"], cwd=ROOT, check=True)
    for mode in ([], ["--delayed-layout"], ["--old-layout"], ["--modern-layout"], ["--wrapped-effects"]):
        subprocess.run(["node", "Djinn-Mark-In-TopBar/tests/djinn_mark.test.cjs", *mode], cwd=ROOT, check=True)


if __name__ == "__main__":
    main()
