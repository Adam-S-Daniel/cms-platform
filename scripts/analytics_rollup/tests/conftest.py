"""Puts scripts/ on sys.path so tests can `import media_archive_capture.<module>`,
the way the workflow runs it (PYTHONPATH=.cms-platform/scripts).

Appended, never inserted first: cross_post's suite puts scripts/cross_post
ahead of scripts/ so its `import cross_post` finds the module, not the package,
and these suites share one pytest run in self-ci.
"""

import sys
from pathlib import Path

for _path in (Path(__file__).resolve().parent.parent.parent, Path(__file__).resolve().parent):
    if str(_path) not in sys.path:
        sys.path.append(str(_path))
