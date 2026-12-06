#!/usr/bin/env bash
# Read-only usage report from PostHog (D-046): four HogQL queries over our custom events, printed as plain tables.
# Usage: scripts/read_analytics.sh [FROM [TO]]  dates YYYY-MM-DD, UTC, both inclusive; default the last 7 days ending today (UTC).
# Sends only {"query":{"kind":"HogQLQuery",...}} bodies to POST /api/projects/792687/query/ (US cloud). Needs curl + jq.
# Key: a PostHog personal API key in ~/.config/harbormaster/posthog_personal_key. The key never reaches argv, output or a
# temp file: it is read into a variable and handed to curl as a header on stdin; API errors are printed with it masked.
# HM_POSTHOG_KEY_FILE and HM_POSTHOG_URL override the key path and the endpoint; they exist for the test (TP-53) only.
set +x
set -u

usage() { echo "usage: scripts/read_analytics.sh [FROM [TO]]  (dates YYYY-MM-DD, UTC, inclusive; default last 7 days)" >&2; exit 2; }

# Dates are the only input that reaches query text: validate before anything else happens.
[ $# -le 2 ] || usage
for d in "$@"; do
  [[ "$d" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || usage
done
if [ $# -ge 1 ]; then FROM="$1"; else
  FROM="$(date -u -v-6d +%F 2>/dev/null || date -u -d '6 days ago' +%F)"
fi
if [ $# -ge 2 ]; then TO="$2"; else TO="$(date -u +%F)"; fi
[[ "$FROM" > "$TO" ]] && { echo "FROM ($FROM) is after TO ($TO)" >&2; usage; }

KEY_FILE="${HM_POSTHOG_KEY_FILE:-$HOME/.config/harbormaster/posthog_personal_key}"
URL="${HM_POSTHOG_URL:-https://us.posthog.com/api/projects/792687/query/}"

if [ ! -f "$KEY_FILE" ] || [ ! -r "$KEY_FILE" ]; then
  echo "PostHog key file missing or unreadable: $KEY_FILE" >&2; exit 1
fi
KEY="$(tr -d ' \t\r\n' < "$KEY_FILE")"
if [ -z "$KEY" ]; then echo "PostHog key file is empty: $KEY_FILE" >&2; exit 1; fi

mask() { local s="$1"; printf '%s' "${s//"$KEY"/[key]}"; }

# query HOGQL -> prints the response JSON on stdout; on any failure prints a masked message to stderr and exits 1
query() {
  local body out rc code resp
  body="$(jq -cn --arg q "$1" '{query: {kind: "HogQLQuery", query: $q}}')"
  out="$(printf 'Authorization: Bearer %s\n' "$KEY" | curl -sS --connect-timeout 10 --max-time 60 \
    -A "harbormaster-read-analytics/1.0" -H @- -H 'Content-Type: application/json' \
    --data "$body" -w '\n%{http_code}' "$URL" 2>&1)"; rc=$?
  if [ "$rc" -ne 0 ]; then echo "request failed (curl exit $rc): $(mask "$out")" >&2; exit 1; fi
  code="${out##*$'\n'}"; resp="${out%$'\n'*}"
  if [ "$code" != "200" ] || ! printf '%s' "$resp" | jq -e '.results | type == "array"' >/dev/null 2>&1; then
    echo "PostHog API error: HTTP $code" >&2
    mask "$resp" >&2; echo >&2
    exit 1
  fi
  printf '%s' "$resp"
}

# table HEADING HOGQL: heading, then the rows as aligned columns (null or "" shown as (none)), or (no rows)
table() {
  local resp
  resp="$(query "$2")" || exit 1
  echo
  echo "== $1 =="
  if [ "$(printf '%s' "$resp" | jq '.results | length')" -eq 0 ]; then echo "(no rows)"; return; fi
  printf '%s' "$resp" | jq -r '
    def cell: if . == null or . == "" then "(none)" else tostring end;
    (.columns | map(cell) | @tsv), (.results[] | map(cell) | @tsv)' | column -t -s "$(printf '\t')"
}

RANGE="timestamp >= toDateTime('$FROM 00:00:00', 'UTC') and timestamp < toDateTime('$TO 00:00:00', 'UTC') + interval 1 day"

echo "Harbormaster analytics, $FROM to $TO inclusive (UTC)"
table "Events" \
  "select event, count() as n from events where $RANGE group by event order by n desc"
table "page_open by shared" \
  "select toString(properties.shared) as shared, count() as n from events where event = 'page_open' and $RANGE group by shared order by n desc"
table "page_open by utm_source" \
  "select toString(properties.utm_source) as utm_source, count() as n from events where event = 'page_open' and $RANGE group by utm_source order by n desc"
table "Unique ids per UTC day (cookieless)" \
  "select toDate(toTimeZone(timestamp, 'UTC')) as day, count(distinct distinct_id) as ids from events where $RANGE group by day order by day"
