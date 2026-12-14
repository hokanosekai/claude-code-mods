#!/bin/sh
# A stand-in for the Bambu Studio CLI, driven by the first line of the model file (the last argument):
#   ok        slice, write result.json and out.3mf, report progress on --pipe
#   generic   like ok, but the 3MF's G-code has the generic start (no filament load)
#   zero      like ok, but grams are 0 (a filament density the CLI could not resolve)
#   fail      write a result.json with a failure code
#   noresult  exit 3 with no result.json
#   hang      sleep, to be killed
# It records its argv and its whole environment next to the output so tests can check them.
here=$(dirname "$0")
out=; export3=; pipe=; src=
while [ $# -gt 0 ]; do
  case "$1" in
    --outputdir) out=$2; shift ;;
    --export-3mf) export3=$2; shift ;;
    --pipe) pipe=$2; shift ;;
    --datadir|--slice|--load-settings|--load-filaments) shift ;;
    --skip-useless-pick) ;;
    *) src=$1 ;;
  esac
  shift
done
mode=$(head -n 1 "$src")
mkdir -p "$out"
env > "$out/env.txt"
echo $$ > "$out/pid.txt"
pwd > "$out/cwd.txt"
case "$mode" in
  hang) sleep 30 & echo $! > "$out/child.pid"; wait; exit 0 ;;
  noresult) echo "boom: cannot open display" >&2; exit 3 ;;
  fail)
    printf '{"return_code": -17, "error_string": "The selected printer is not compatible with the process preset.", "sliced_plates": []}' > "$out/result.json"
    exit 239 ;;
esac
if [ -n "$pipe" ]; then
  printf '{"message":"Slicing begins","plate_count":1,"plate_index":1,"plate_percent":4,"total_percent":6}\n{"message":"Generating G-code","plate_count":1,"plate_index":1,"plate_percent":80,"total_percent":75}\n' > "$pipe"
fi
g1=20.1; g2=5.4
[ "$mode" = zero ] && { g1=0.0; g2=0.0; }
printf '{"return_code": 0, "error_string": "Success.", "sliced_plates": [{"id": 1, "total_predication": 3600.4, "warning_message": "", "filaments": [{"id": 1, "total_used_g": %s}, {"id": 2, "total_used_g": %s}]}]}' "$g1" "$g2" > "$out/result.json"
fixture=ok_two_filaments.3mf
[ "$mode" = generic ] && fixture=generic_start.3mf
cp "$here/../../threemf/testdata/$fixture" "$out/$export3"
exit 0
