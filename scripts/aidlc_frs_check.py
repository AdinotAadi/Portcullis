#!/usr/bin/env python3
"""Check a Functional Requirements Specification (inception/frs-builder.md, rules FRS-1 to FRS-12). Standard library only.

  aidlc_frs_check.py <frs.md> [--answers [LABEL=]FILE]...
  aidlc_frs_check.py --selftest
--answers reads an owner answer file ("## Question N" blocks with an "[Answer]:" line). Each answered question
needs a row in Owner decisions that names it as LABEL plus the number (default label Q, for example Q5 or GQ1).
The script checks structure and evidence. It cannot judge if a requirement is wise. The owner does that.
Findings print as 'FRS-<CODE>: <text>'. Exit: 0 pass, 1 any finding, 2 usage error, 3 file unreadable.
"""
import re
import sys
import tempfile
from pathlib import Path

SECTIONS = ['Problem', 'Challenge', 'Options', 'Scope', 'Users and permissions', 'User flows', 'Experience states',
            'Requirements', 'Decision tables', 'Limits', 'Owner decisions', 'Edge cases', 'Error matrix', 'Data and integration', 'Security and abuse cases', 'Risks',
            'Open questions', 'Acceptance criteria', 'Self-check', 'Handoff']
CLASSES = ['boundary', 'duplicate', 'concurrency', 'partial-failure', 'time', 'permission', 'volume', 'hostile-input',
           'outage', 'migration', 'abuse']
VAGUE = ['fast', 'quick', 'quickly', 'secure', 'user-friendly', 'scalable', 'robust', 'easy', 'intuitive', 'flexible',
         'efficient', 'seamless', 'reliable', 'performant', 'modern', 'appropriate', 'adequate', 'etc', 'and/or', 'as needed']
VAGUE_RE = re.compile(r'(?<![\w-])(' + '|'.join(re.escape(v) for v in VAGUE) + r')(?![\w-])', re.I)
PRIORITY = {'must', 'should', 'could'}
TAGS = {'FACT', 'ASSUMPTION', 'DECISION'}
STATES = ['empty', 'loading', 'offline', 'error', 'partial', 'success']
SOURCE_RE = re.compile(r'https?://|`[^`]+`|\bowner\b|\buser\b|\banswer\b|\bQ\d+|\btest\b|\bspike\b|\bdocument\b', re.I)
BUDGET = {'spike': {'must': 12, 'fr': 20}, 'full': {'fr': 40}}
SELF_ITEMS = 14
LIMIT_STOP = {'the', 'a', 'an', 'this', 'that', 'its', 'each', 'no', 'any', 'at', 'one', 'same', 'their', 'such', 'of'}


def sections(text):
    out, name, buf, fenced = {}, None, [], False
    for line in text.splitlines():
        if line.lstrip().startswith('```'):
            fenced = not fenced
        m = None if fenced else re.match(r'^##\s+(.+?)\s*$', line)
        if m:
            if name:
                out[name] = '\n'.join(buf)
            name, buf = m.group(1), []
        elif name:
            buf.append(line)
    if name:
        out[name] = '\n'.join(buf)
    return out


def table(body):
    """Rows of the first table in body as dicts keyed by lower-case header. Returns [] if none."""
    rows, header = [], None
    for line in body.splitlines():
        s = line.strip()
        if not s.startswith('|'):
            if header and rows:
                break
            continue
        cells = [c.strip() for c in s.strip('|').split('|')]
        if all(re.fullmatch(r':?-{2,}:?', c) for c in cells):
            continue
        if header is None:
            header = [c.lower() for c in cells]
        else:
            rows.append(dict(zip(header, cells + [''] * (len(header) - len(cells)))))
    return rows


def tables(body):
    """All tables in body, each a list of row dicts."""
    chunks, cur = [], []
    for line in body.splitlines():
        if line.strip().startswith('|'):
            cur.append(line)
        elif cur:
            chunks.append('\n'.join(cur))
            cur = []
    if cur:
        chunks.append('\n'.join(cur))
    return [table(c) for c in chunks]


def check(text, answers=None):
    f = []

    def bad(code, msg):
        f.append(f'FRS-{code}: {msg}')

    header = dict(re.findall(r'^([A-Za-z][A-Za-z -]*):[ \t]*(.*)$', text.split('\n## ', 1)[0], re.M))
    status = header.get('Status', '').strip().lower()
    if status not in ('draft', 'approved'):
        bad('HEADER', 'Status must be draft or approved')
    if 'FR' not in header.get('Requirement prefixes', ''):
        bad('HEADER', 'the line "Requirement prefixes: FR, NFR" is missing')
    if not header.get('Source', '').strip() or '{{' in header.get('Source', ''):
        bad('HEADER', 'Source is empty')
    form = header.get('Form', '').strip().lower()
    if form not in BUDGET:
        bad('HEADER', 'Form must be full or spike')
    if '{{' in text:
        bad('PLACEHOLDER', f'{text.count("{{")} unresolved {{...}} placeholder(s)')
    sec = sections(text)
    needed = SECTIONS + (['Hypotheses'] if form == 'spike' else [])
    for s in needed:
        if s not in sec or not sec[s].strip():
            bad('SECTION', f'section "{s}" is missing or empty')
    if any(s not in sec for s in needed):
        return f

    # Problem and metrics
    prob = sec['Problem']
    for label in ('Given', 'Restated', 'Root cause', 'Affected', 'Cost of doing nothing'):
        if not re.search(r'^' + label + r':[ \t]*\S', prob, re.M):
            bad('PROBLEM', f'line "{label}:" is missing or empty')
    metrics = table(prob)
    if not metrics or not any(re.search(r'\d', r.get('target', '')) for r in metrics):
        bad('METRIC', 'no success metric has a number in its Target')

    # Challenge
    ch = sec['Challenge']
    for label in ('Steelman', 'Strongest objection'):
        if not re.search(r'^' + label + r':[ \t]*\S', ch, re.M):
            bad('CHALLENGE', f'line "{label}:" is missing or empty')
    tabs = tables(ch)
    assumptions = tabs[0] if tabs else []
    premortem = tabs[1] if len(tabs) > 1 else []
    if not assumptions:
        bad('ASSUMPTION', 'no assumption table')
    ids_seen = set()
    for r in assumptions:
        if r.get('tag', '').upper() not in TAGS:
            bad('ASSUMPTION', f'{r.get("id")}: Tag must be FACT, ASSUMPTION or DECISION')
        src = (r.get('source or owner') or r.get('confirm by') or '').strip()
        if not src:
            bad('ASSUMPTION', f'{r.get("id")}: Source or owner is empty')
        elif r.get('tag', '').upper() == 'FACT' and not SOURCE_RE.search(src):
            bad('SOURCE', f'{r.get("id")}: a FACT needs a source (URL, file, owner answer or test). Else tag it ASSUMPTION')
    if len([r for r in premortem if r.get('failure story')]) < 3 or any(not r.get('mitigation') for r in premortem):
        bad('PREMORTEM', 'need at least 3 pre-mortem rows, each with a mitigation')

    # Options
    opts = table(sec['Options'])
    if len(opts) < 3:
        bad('OPTIONS', 'need at least 3 options')
    if not any(re.search(r'do nothing|no change|process', r.get('option', ''), re.I) for r in opts):
        bad('OPTIONS', 'no do-nothing or process-change option')
    for r in opts:
        if not all(r.get(k) for k in ('benefit', 'cost', 'risk', 'reversible')):
            bad('OPTIONS', f'{r.get("id")}: an empty cell')
    rec = re.search(r'^Recommended:[ \t]*(OPT-\w+)\b.*\bbecause\b\s*\S', sec['Options'], re.M)
    if not rec or rec.group(1) not in {r.get('id') for r in opts}:
        bad('OPTIONS', 'line "Recommended: OPT-x because ..." is missing or names no listed option')

    # Scope
    if not re.search(r"^\s*[-*]\s+Won't:\s*\S", sec['Scope'], re.M):
        bad('SCOPE', "no \"- Won't:\" line. State what this change does not do")

    # Users
    users = table(sec['Users and permissions'])
    if not users or any(not r.get('can') or not r.get('cannot') for r in users):
        bad('USERS', 'each role needs Can and Cannot')

    # Flows
    flows = re.split(r'^###\s+', sec['User flows'], flags=re.M)[1:]
    if not flows:
        bad('FLOW', 'no flow subsection (### UF-n)')
    for fl in flows:
        name = fl.split('\n', 1)[0].strip()
        if not re.match(r'UF-\d+', name):
            bad('FLOW', f'"{name}": a flow heading starts with UF-n')
        for k in ('Entry', 'Main', 'Alternative', 'Exception'):
            if not re.search(r'^- ' + k + r':[ \t]*\S', fl, re.M):
                bad('FLOW', f'{name}: no "- {k}:" line')
        if '```mermaid' not in fl or 'Text alternative:' not in fl:
            bad('FLOW', f'{name}: needs a Mermaid diagram and a "Text alternative:" line')

    # States
    states = table(sec['Experience states'])
    if not states or any(not v for r in states for v in r.values()):
        bad('STATES', 'a state cell is empty. Write n/a and the reason')
    elif any(s not in states[0] for s in STATES):
        bad('STATES', 'the table needs the six state columns: ' + ', '.join(STATES))

    # Requirements
    reqs = table(sec['Requirements'])
    ids = [r.get('id', '') for r in reqs]
    if not reqs:
        bad('REQUIREMENT', 'no requirement rows')
    for i in set(ids):
        if ids.count(i) > 1:
            bad('REQUIREMENT', f'{i} is used twice')
    for r in reqs:
        i, t = r.get('id', ''), r.get('requirement', '')
        if not re.fullmatch(r'N?FR-\d+', i):
            bad('REQUIREMENT', f'{i}: an ID is FR-n or NFR-n')
        if not re.search(r'\bshall\b', t, re.I):
            bad('REQUIREMENT', f'{i}: no "shall"')
        if len(re.findall(r'\bshall\b', t, re.I)) > 1:
            bad('SHALL', f'{i}: more than one "shall". Split it into one requirement for each')
        if r.get('priority', '').lower() not in PRIORITY:
            bad('REQUIREMENT', f'{i}: Priority is Must, Should or Could')
        if not r.get('source'):
            bad('REQUIREMENT', f'{i}: Source is empty')
        if i.startswith('NFR') and not re.search(r'\d', t):
            bad('NFR-MEASURE', f'{i}: an NFR needs a number')
        if VAGUE_RE.search(t) and not re.search(r'\d', t):
            bad('VAGUE', f'{i}: vague word "{VAGUE_RE.search(t).group(1)}" with no number')
    req_ids = set(ids)
    n_fr = len([i for i in ids if i.startswith('FR-')])
    n_must = len([r for r in reqs if r.get('id', '').startswith('FR-') and r.get('priority', '').lower() == 'must'])
    budget = BUDGET.get(form, {})
    if form == 'spike' and (n_must > budget['must'] or n_fr > budget['fr']):
        bad('SIZE', f'spike form allows {budget["must"]} Must and {budget["fr"]} FR. Found {n_must} Must and {n_fr} FR. Cut scope or change the form with the owner')
    if form == 'full' and n_fr > budget['fr'] and not re.search(r'\S', header.get('Size approval', '').replace('{{', '')):
        bad('SIZE', f'full form allows {budget["fr"]} FR. Found {n_fr}. Cut scope, split into phases, or add "Size approval:" with the owner words')
    if form == 'spike':
        hy = table(sec['Hypotheses'])
        if not hy or any(not v for r in hy for v in r.values()):
            bad('HYPOTHESIS', 'each hypothesis needs a test and an end condition')

    # Decision tables and lifecycle
    dt = sec['Decision tables']
    reason = r'N/A:[ \t]*(?:\S+[ \t]+){2,}\S+'
    if not re.search(r'^Tables:[ \t]*' + reason, dt, re.M):
        rows = table(dt)
        if not rows or not all(r.get('result') and r.get('precedence') for r in rows):
            bad('DECISION', 'need a decision table with Result and Precedence, or a line "Tables: N/A: reason"')
        else:
            nums = [re.match(r'\d+', r['precedence']).group() if re.match(r'\d+', r['precedence']) else None for r in rows]
            if None in nums:
                bad('DECISION', 'each Precedence starts with a number')
            elif len(set(nums)) != len(nums):
                bad('DECISION', 'two rows have the same precedence number. Give each row its own rank')
            if not any(re.match(r'(any other|otherwise)', r.get('inputs', '').strip(), re.I) for r in rows):
                bad('DECISION', 'no catch-all row. Add a last row that starts with "Any other"')
    if not re.search(r'^Lifecycle:[ \t]*' + reason, dt, re.M):
        for k in ('Start triggers', 'End triggers', 'At the limit'):
            if not re.search(r'^' + k + r':[ \t]*\S', dt, re.M):
                bad('LIFECYCLE', f'line "{k}:" is missing. Or write "Lifecycle: N/A: reason"')

    # Limits
    lim = sec['Limits']
    scan = '\n'.join([sec['Requirements'], sec['Acceptance criteria'], sec['Decision tables'], sec.get('Hypotheses', '')])
    terms = {m.lower() for m in re.findall(r'\b([A-Za-z]+) limit\b', scan)} - LIMIT_STOP
    if re.search(r'^N/A:[ \t]*(?:\S+[ \t]+){2,}\S+', lim, re.M):
        if terms:
            bad('LIMIT', 'the text names a limit (' + ', '.join(sorted(terms)) + ') but the Limits section says N/A')
    else:
        lrows = table(lim)
        if not lrows or any(not r.get('name') or not re.search(r'\d', r.get('value', '')) for r in lrows):
            bad('LIMIT', 'each limit needs a Name and a Value with a number, or write "N/A: reason"')
        else:
            listed = ' '.join(r['name'].lower() for r in lrows)
            for t in sorted(terms):
                if t not in listed:
                    bad('LIMIT', f'the text names the {t} limit but the Limits table has no row for it')

    # Owner decisions
    od = sec['Owner decisions']
    if not re.search(r'^N/A:[ \t]*\S', od, re.M):
        rows = table(od)
        if not rows:
            bad('OWNER', 'no owner decision table and no "N/A:" line')
        for r in rows:
            refs = set(re.findall(r'N?FR-\d+', r.get('carried by', '')))
            if not r.get('decision'):
                bad('OWNER', f'{r.get("id")}: Decision is empty')
            elif not (refs and refs <= req_ids) and "won't" not in r.get('carried by', '').lower():
                bad('OWNER', f'{r.get("id")}: Carried by names no listed requirement and no Won\'t')
    for label, nums in (answers or {}).items():
        for n in sorted(nums):
            if not re.search(r'(?<![A-Za-z])' + re.escape(label) + str(n) + r'\b', od):
                bad('OWNER-ANSWER', f'owner answer {label}{n} has no row in Owner decisions')

    # Acceptance
    acs = table(sec['Acceptance criteria'])
    ecs = table(sec['Edge cases'])
    ab = table(sec['Security and abuse cases'])
    ec_ids = {r.get('id') for r in ecs}
    abu_ids = {r.get('id') for r in ab}
    covered = set()
    if not acs:
        bad('ACCEPTANCE', 'no criteria')
    for r in acs:
        i, t = r.get('id', ''), r.get('criterion', '')
        if not all(re.search(w, t, re.I) for w in (r'\bgiven\b', r'\bwhen\b', r'\bthen\b')):
            bad('ACCEPTANCE', f'{i}: needs Given, when and then')
        traced = set(re.findall(r'(?:N?FR|EC|ABU)-\d+', r.get('traces to', '')))
        fr_t = {x for x in traced if x.startswith(('FR-', 'NFR-'))}
        if not traced or not fr_t <= req_ids or not (traced - fr_t) <= (ec_ids | abu_ids):
            bad('ACCEPTANCE', f'{i}: Traces to names no listed requirement, edge case or abuse case')
        covered |= traced
        if VAGUE_RE.search(t) and not re.search(r'\d', t):
            bad('VAGUE', f'{i}: vague word "{VAGUE_RE.search(t).group(1)}" with no number')
    ac_ids = {r.get('id') for r in acs}
    for r in reqs:
        if r.get('priority', '').lower() == 'must' and r.get('id') not in covered:
            bad('UNTESTED', f'{r.get("id")}: a Must requirement has no acceptance criterion')

    # Edge cases
    seen = {r.get('class', '').lower() for r in ecs}
    for c in CLASSES:
        if c not in seen:
            bad('EDGE', f'no row for the class "{c}"')
    for r in ecs:
        st, by = r.get('status', '').lower(), r.get('handled by', '')
        if st == 'covered':
            if r.get('id') not in covered:
                bad('UNTESTED-CASE', f'{r.get("id")}: a covered edge case has no acceptance criterion that traces to it')
            refs = set(re.findall(r'(?:N?FR|AC)-\d+', by))
            if not refs or not refs <= (req_ids | ac_ids):
                bad('EDGE', f'{r.get("id")}: covered needs an existing FR, NFR or AC ID')
        elif st == 'not-applicable':
            if len(by.split()) < 3:
                bad('EDGE', f'{r.get("id")}: not-applicable needs a reason of 3 words or more')
        elif st == 'open':
            if status == 'approved':
                bad('EDGE', f'{r.get("id")}: open edge case in an approved FRS')
        else:
            bad('EDGE', f'{r.get("id")}: Status is covered, not-applicable or open')

    # Error matrix, data, abuse, risks
    em = table(sec['Error matrix'])
    if not em or any(not v for r in em for v in r.values()):
        bad('ERRORS', 'error matrix is empty or has an empty cell')
    if len(re.sub(r'<!--.*?-->', '', sec['Data and integration'], flags=re.S).strip()) < 20:
        bad('DATA', 'Data and integration has no content')
    for k in ('Retention', 'Readers', 'Sensitive data'):
        if not re.search(r'^' + k + r':[ \t]*\S', sec['Data and integration'], re.M):
            bad('DATA', f'line "{k}:" is missing. Write a value or "N/A: reason"')
    if not ab:
        bad('ABUSE', 'no abuse case')
    for r in ab:
        if r.get('id') not in covered:
            bad('UNTESTED-CASE', f'{r.get("id")}: an abuse case has no acceptance criterion that traces to it')
        traced = set(re.findall(r'N?FR-\d+', r.get('traces to', '')))
        if not traced or not traced <= req_ids:
            bad('ABUSE', f'{r.get("id")}: Traces to names no listed requirement')
        if not re.search(r'in-process|localhost|loopback|127\.', r.get('sandbox target', ''), re.I):
            bad('ABUSE', f'{r.get("id")}: Sandbox target is in-process or localhost')
    risks = table(sec['Risks'])
    if not risks or any(not v for r in risks for v in r.values()):
        bad('RISK', 'risk table is empty or has an empty cell')

    # Open questions
    oq = sec['Open questions']
    if not re.search(r'^\s*N/A:\s*\S', oq, re.M):
        rows = table(oq)
        if not rows:
            bad('QUESTION', 'no question table and no "N/A:" line')
        for r in rows:
            if not r.get('why it matters') or not r.get('proposed default'):
                bad('QUESTION', f'{r.get("id")}: needs Why it matters and a Proposed default')
            if r.get('status', '').lower() == 'open' and status == 'approved':
                bad('QUESTION', f'{r.get("id")}: an open question in an approved FRS')

    # Self-check
    sc = table(sec['Self-check'])
    nos = [re.sub(r'\D', '', r.get('no', '')) for r in sc]
    if sorted(nos, key=lambda x: int(x) if x else 0) != [str(n) for n in range(1, SELF_ITEMS + 1)]:
        bad('SELFCHECK', f'the Self-check table needs the {SELF_ITEMS} numbered items of the pre-review list')
    for r in sc:
        a = r.get('answer', '').strip().lower()
        if a == 'no':
            bad('SELFCHECK', f'item {r.get("no")} is answered no. Fix the FRS first')
        elif a not in ('yes', 'n/a'):
            bad('SELFCHECK', f'item {r.get("no")}: Answer is yes or n/a')
        elif len(r.get('evidence', '').strip()) < 3:
            bad('SELFCHECK', f'item {r.get("no")}: Evidence is empty. Name an ID or a section')

    # Handoff
    ho = sec['Handoff']
    for label in ('Scope lock candidates', 'Won\'t list for the scope lock', 'Test specs', 'Break test inputs', 'First unit of work'):
        if not re.search(r'^' + re.escape(label) + r':[ \t]*\S', ho, re.M):
            bad('HANDOFF', f'line "{label}:" is missing or empty')
    return f


GOOD = """# FRS: Export report

Status: draft
Requirement prefixes: FR, NFR
Source: user request, 2026-01-01
Form: full

## Problem
Given: "Add an export button."
Restated: Staff cannot take report data out of the tool.
Root cause: ASSUMPTION. Staff copy rows by hand.
Affected: 40 staff, daily.
Cost of doing nothing: 2 hours of manual work each day.

| ID | Metric | Baseline | Target |
|---|---|---|---|
| SM-1 | Minutes to produce a report | 30 | 2 |

## Challenge
Steelman: A one-click export removes a daily manual task.
Strongest objection: A shared read-only view may remove the need to export.

| ID | Tag | Statement | Confirm by |
|---|---|---|---|
| AS-1 | ASSUMPTION | Staff need CSV | owner, ask the team |
| AS-2 | FACT | The report page lists rows | `src/report.py` |

| ID | Failure story | Early warning | Mitigation |
|---|---|---|---|
| PM-1 | Export leaks rows the user may not see | audit log | FR-2 |
| PM-2 | Large export freezes the page | slow tests | NFR-1 |
| PM-3 | File opens with broken characters | support tickets | FR-3 |

## Options
| ID | Option | Benefit | Cost | Risk | Reversible |
|---|---|---|---|---|---|
| OPT-A | Do nothing | none | 0 | daily loss | yes |
| OPT-B | CSV export of the visible rows | saves time | 2 to 3 days | low | yes, remove button |
| OPT-C | Scheduled exports by email | saves more | 2 weeks | medium | partly |

Recommended: OPT-B because it meets SM-1 at the lowest cost and risk.

## Scope
- In: CSV export of the rows a user can see.
- Won't: Scheduled export or any other file format.

## Users and permissions
| Role | Can | Cannot |
|---|---|---|
| Staff | export own rows | export rows of other teams |

## User flows
### UF-1 Export
- Entry: user is on the report page.
- Main: user selects Export and receives a file.
- Alternative: user filters first and exports the filtered rows.
- Exception: export fails and the user sees a retry message.

```mermaid
%% Title: Export
flowchart TD
  A[Report page] --> B[Export]
  B --> C[File]
```
Text alternative: The user opens the report, selects Export, and gets a file.

## Experience states
| Step or screen | Empty | Loading | Offline | Error | Partial | Success |
|---|---|---|---|---|---|---|
| Export button | disabled with a hint | spinner | message, retry when online | retry message | n/a, all or nothing | file downloads |

## Requirements
| ID | Requirement | Priority | Source |
|---|---|---|---|
| FR-1 | When the user selects Export, the system shall download the visible rows as CSV. | Must | UF-1 |
| FR-2 | The system shall export only rows the user may view. | Must | PM-1 |
| FR-3 | The system shall write the file in UTF-8 with a header row. | Should | PM-3 |
| NFR-1 | The system shall finish an export of 10000 rows within 5 seconds. | Should | SM-1 |

## Decision tables
Tables: N/A: the export has no verdict, status or mode
Lifecycle: N/A: an export is one request with no run state

## Limits
N/A: the export has no run, time or event limit

## Owner decisions
| ID | Decision | Carried by |
|---|---|---|
| OD-1 | Owner: "CSV is enough" | FR-1, FR-3 |

## Edge cases
| ID | Class | Case | Handled by | Status |
|---|---|---|---|---|
| EC-1 | boundary | zero rows | FR-1 | covered |
| EC-2 | duplicate | double click | FR-1 | covered |
| EC-3 | concurrency | rows change during export | NFR-1 | covered |
| EC-4 | partial-failure | connection drops | AC-1 | covered |
| EC-5 | time | timezone of date columns | FR-3 | covered |
| EC-6 | permission | role removed during export | FR-2 | covered |
| EC-7 | volume | 1 million rows | NFR-1 | covered |
| EC-8 | hostile-input | cell starts with equals sign | FR-3 | covered |
| EC-9 | outage | storage is down | AC-1 | covered |
| EC-10 | migration | no old data | no old data exists | not-applicable |
| EC-11 | abuse | scripted repeated export | FR-2 | covered |

## Error matrix
| Condition | System response | User sees | Recovery |
|---|---|---|---|
| Export fails | no file, log entry | "Export failed. Try again." | select Export again |

## Data and integration
The change reads report rows. It writes no data. The file is not stored on the server.
Retention: N/A: the server keeps no file.
Readers: the user who exported the file.
Sensitive data: report rows, as the user may already view them.

## Security and abuse cases
| ID | Abuse case | Traces to | Sandbox target |
|---|---|---|---|
| ABU-1 | User requests rows of another team | FR-2 | in-process |

## Risks
| ID | Risk | Likelihood | Impact | Response |
|---|---|---|---|---|
| RK-1 | Large export slows the service | medium | medium | NFR-1 limit |

## Open questions
N/A: none

## Acceptance criteria
| ID | Criterion | Traces to |
|---|---|---|
| AC-1 | Given a failed export, when the user selects Export again, then a file downloads within 5 seconds. | FR-1, NFR-1, EC-4, EC-9 |
| AC-2 | Given a user of team A, when they export, then the file holds 0 rows of team B. | FR-2, EC-6, EC-11, ABU-1 |
| AC-3 | Given a report with 0 rows, when the user exports, then the file holds the header row only. | FR-1, EC-1 |
| AC-4 | Given a double click, when the export runs, then 1 file downloads. | FR-1, EC-2 |
| AC-5 | Given rows that change during the export, when the file downloads, then it holds one consistent snapshot. | NFR-1, EC-3 |
| AC-6 | Given a date column, when the file downloads, then the dates use UTC. | FR-3, EC-5 |
| AC-7 | Given 1000000 rows, when the user exports, then the file downloads or a size message shows within 5 seconds. | NFR-1, EC-7 |
| AC-8 | Given a cell that starts with an equals sign, when the file downloads, then the cell is escaped. | FR-3, EC-8 |

## Self-check
| No | Question | Answer | Evidence |
|---|---|---|---|
| 1 | q1 | yes | FR-1 |
| 2 | q2 | yes | FR-1 |
| 3 | q3 | yes | FR-1 |
| 4 | q4 | yes | FR-1 |
| 5 | q5 | yes | FR-1 |
| 6 | q6 | yes | FR-1 |
| 7 | q7 | yes | FR-1 |
| 8 | q8 | yes | FR-1 |
| 9 | q9 | yes | FR-1 |
| 10 | q10 | yes | FR-1 |
| 11 | q11 | yes | FR-1 |
| 12 | q12 | yes | FR-1 |
| 13 | q13 | yes | FR-1 |
| 14 | q14 | yes | FR-1 |

## Handoff
Scope lock candidates: the report page component and its export function.
Won't list for the scope lock: scheduled export, other file formats.
Test specs: one row for each AC in test-specs/export.test-spec.md.
Break test inputs: ABU-1.
First unit of work: report-export
"""


TABLE = '| Inputs | Result | Precedence |\n|---|---|---|\n| Export fails | Error | 1 |\n| Any other case | Success | 2 |\n'


def extra_rows(n):
    return ''.join(f'| FR-{100 + k} | When x{k}, the system shall do y{k}. | Must | UF-1 |\n' for k in range(n))


def spike(doc, musts):
    doc = doc.replace('Form: full', 'Form: spike').replace('## Scope', '## Hypotheses\n| ID | Hypothesis | How tested | Done when |\n|---|---|---|---|\n| H-1 | a | b | 3 runs |\n\n## Scope')
    return doc.replace('| NFR-1 |', extra_rows(musts) + '| NFR-1 |')


def selftest():
    def codes(t):
        return sorted({x.split(':')[0] for x in check(t)})

    assert check(GOOD) == [], check(GOOD)
    assert check(GOOD.replace('Tables: N/A: the export has no verdict, status or mode', TABLE)) == [], check(GOOD.replace('Tables: N/A: the export has no verdict, status or mode', TABLE))
    assert check(GOOD, {'Q': set()}) == []
    assert check(GOOD.replace('| OD-1 | Owner: "CSV is enough" |', '| OD-1 | Owner: Q1 "CSV is enough" |'), {'Q': {1}}) == []
    assert check(GOOD.replace('FR-1, FR-3 |\n\n## Edge', 'FR-1, FR-3 |\n| OD-2 | Q2 and GQ2 | FR-1 |\n\n## Edge').replace('| OD-1 | Owner:', '| OD-1 | Q1 Owner:'), {'Q': {1, 2}, 'GQ': {2}}) == []
    assert [x for x in check(spike(GOOD, 5)) if 'SIZE' in x] == []
    assert [x for x in check(GOOD.replace('Form: full', 'Form: full\nSize approval: "Owner: ok"').replace('| NFR-1 |', extra_rows(41) + '| NFR-1 |')) if 'SIZE' in x] == []
    cases = [
        ('FRS-PLACEHOLDER', GOOD.replace('Export report', '{{name}}')),
        ('FRS-SECTION', GOOD.replace('## Risks', '## Other')),
        ('FRS-VAGUE', GOOD.replace('within 5 seconds', 'quickly').replace('within 5 seconds', 'quickly')),
        ('FRS-NFR-MEASURE', GOOD.replace('10000 rows within 5 seconds', 'many rows fast')),
        ('FRS-UNTESTED', GOOD.replace('| FR-2, EC-6, EC-11, ABU-1 |', '| EC-6, EC-11, ABU-1 |')),
        ('FRS-EDGE', GOOD.replace('| EC-7 | volume |', '| EC-7 | other |')),
        ('FRS-FLOW', GOOD.replace('- Exception: export fails and the user sees a retry message.\n', '')),
        ('FRS-OPTIONS', GOOD.replace('| OPT-C | Scheduled exports by email | saves more | 2 weeks | medium | partly |\n', '')),
        ('FRS-PREMORTEM', GOOD.replace('| PM-3 | File opens with broken characters | support tickets | FR-3 |\n', '')),
        ('FRS-SCOPE', GOOD.replace("- Won't:", '- Not:')),
        ('FRS-ASSUMPTION', GOOD.replace('| ASSUMPTION | Staff need CSV |', '| GUESS | Staff need CSV |')),
        ('FRS-ABUSE', GOOD.replace('| in-process |', '| prod.example.com |')),
        ('FRS-HANDOFF', GOOD.replace('First unit of work: report-export', 'First unit of work:')),
        ('FRS-HEADER', GOOD.replace('Status: draft', 'Status: maybe')),
        ('FRS-QUESTION', GOOD.replace('N/A: none', '| ID | Question | Why it matters | Proposed default | Status |\n|---|---|---|---|---|\n| OQ-1 | Which format? |  |  | open |').replace('Status: draft', 'Status: approved')),
        ('FRS-ACCEPTANCE', GOOD.replace('then a file downloads', 'a file downloads')),
        ('FRS-STATES', GOOD.replace('| spinner |', '|  |')),
        ('FRS-STATES', GOOD.replace('| Offline |', '| Other |')),
        ('FRS-SHALL', GOOD.replace('shall export only rows the user may view.', 'shall export only rows the user may view and shall log the export.')),
        ('FRS-SOURCE', GOOD.replace('`src/report.py`', 'common knowledge')),
        ('FRS-SELFCHECK', GOOD.replace('| 3 | q3 | yes | FR-1 |', '| 3 | q3 | no | FR-1 |')),
        ('FRS-SELFCHECK', GOOD.replace('| 14 | q14 | yes | FR-1 |\n', '')),
        ('FRS-SELFCHECK', GOOD.replace('| 5 | q5 | yes | FR-1 |', '| 5 | q5 | yes |  |')),
        ('FRS-DECISION', GOOD.replace('Tables: N/A: the export has no verdict, status or mode', TABLE.replace('| Any other case | Success | 2 |\n', ''))),
        ('FRS-DECISION', GOOD.replace('Tables: N/A: the export has no verdict, status or mode', TABLE.replace('| 2 |', '| 1 |'))),
        ('FRS-LIMIT', GOOD.replace('within 5 seconds. | Should | SM-1 |', 'within 5 seconds of the time limit. | Should | SM-1 |')),
        ('FRS-LIMIT', GOOD.replace('N/A: the export has no run, time or event limit', '| Name | Value | Source |\n|---|---|---|\n| time | none | owner |')),
        ('FRS-UNTESTED-CASE', GOOD.replace(', EC-2 |', ' |').replace('| FR-1, EC-2 |', '| FR-1 |')),
        ('FRS-UNTESTED-CASE', GOOD.replace('FR-2, EC-6, EC-11, ABU-1', 'FR-2, EC-6, EC-11')),
        ('FRS-DATA', GOOD.replace('Readers: the user who exported the file.\n', '')),
        ('FRS-OWNER-ANSWER', GOOD, {'Q': {1, 2}}),
        ('FRS-HEADER', GOOD.replace('Form: full', 'Form: big')),
        ('FRS-DECISION', GOOD.replace('Tables: N/A: the export has no verdict, status or mode', 'Tables: N/A: none')),
        ('FRS-LIFECYCLE', GOOD.replace('Lifecycle: N/A: an export is one request with no run state', 'Start triggers: a click.')),
        ('FRS-OWNER', GOOD.replace('| OD-1 | Owner: "CSV is enough" | FR-1, FR-3 |', '| OD-1 | Owner: "CSV is enough" | FR-9 |')),
        ('FRS-SIZE', GOOD.replace('| NFR-1 |', extra_rows(41) + '| NFR-1 |')),
        ('FRS-SIZE', spike(GOOD, 16)),
        ('FRS-HYPOTHESIS', spike(GOOD, 1).replace('| H-1 | a | b | 3 runs |', '| H-1 | a |  |  |')),
    ]
    for code, doc, *ans in cases:
        got = sorted({x.split(':')[0] for x in check(doc, *ans)})
        assert code in got, (code, got)
    # approved with an open edge case fails, draft passes
    assert 'FRS-EDGE' in codes(GOOD.replace('| FR-2 | covered |', '| FR-2 | open |').replace('Status: draft', 'Status: approved'))
    assert 'FRS-EDGE' not in codes(GOOD.replace('| FR-2 | covered |', '| FR-2 | open |'))
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / 'frs.md'
        p.write_text(GOOD, encoding='utf-8')
        assert main([str(p)]) == 0
        assert main([str(Path(d) / 'missing.md')]) == 3
        qa = Path(d) / 'q.md'
        qa.write_text('## Question 1\nWhat?\n[Answer]: A\n\n## Question 2\nWhy?\n[Answer]:\n\n## Question 3\nHow?\n[Answer]: B\n', encoding='utf-8')
        assert parse_answers(qa.read_text(encoding='utf-8')) == {1, 3}
        assert main([str(p), '--answers', str(qa)]) == 1
        assert main([str(p), '--answers', 'Q=' + str(Path(d) / 'none.md')]) == 3
    print('OK: aidlc_frs_check selftest (%d cases)' % (len(cases) + 4))
    return 0


def parse_answers(text):
    """Numbers of the questions that have a non-empty [Answer]: line."""
    out = set()
    for m in re.finditer(r'^#+\s*Question\s+(\d+)\b(.*?)(?=^#+\s*Question\s+\d+\b|\Z)', text, re.M | re.S):
        a = re.search(r'^\[Answer\]:[ \t]*(\S.*)$', m.group(2), re.M)
        if a:
            out.add(int(m.group(1)))
    return out


def main(argv):
    if argv == ['--selftest']:
        return selftest()
    answers, rest, i = {}, [], 0
    while i < len(argv):
        if argv[i] == '--answers' and i + 1 < len(argv):
            label, _, path = argv[i + 1].rpartition('=')
            try:
                answers[label or 'Q'] = parse_answers(Path(path).read_text(encoding='utf-8'))
            except OSError as e:
                print(f'UNREADABLE: {e}')
                return 3
            i += 2
        else:
            rest.append(argv[i])
            i += 1
    argv = rest
    if len(argv) != 1 or argv[0].startswith('-'):
        print(__doc__)
        return 2
    try:
        text = Path(argv[0]).read_text(encoding='utf-8')
    except OSError as e:
        print(f'UNREADABLE: {e}')
        return 3
    found = check(text, answers)
    for x in found:
        print(x)
    print('FRS-CHECK: ' + ('PASS' if not found else f'FAIL ({len(found)} finding(s))'))
    return 1 if found else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
