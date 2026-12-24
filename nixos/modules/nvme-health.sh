# shellcheck shell=bash
# Reads the health log of every NVMe drive with smartctl and writes it as node-exporter textfile
# metrics atomically to $TEXTFILE_DIR/nvme_health.prom. When a drive can't be read, or fewer than
# $DRIVE_COUNT drives are there, it fails and leaves the last file, so the old timestamp shows the
# gap. NVME_CLASS_DIR lists the drives, and SMARTCTL names the smartctl it runs, so
# nixos/checks/nvme-health.nix can swap both.
smartctl="${SMARTCTL:-smartctl}"
class_dir="${NVME_CLASS_DIR:-/sys/class/nvme}"

reports=$(mktemp)
trap 'rm -f "$reports"' EXIT

found=0
for entry in "$class_dir"/nvme*; do
  [ -e "$entry" ] || continue
  found=$((found + 1))
  drive="/dev/$(basename "$entry")"
  status=0
  # smartctl's exit status is a bit mask: bits 0 to 2 mean that it could not read the drive, and the
  # higher ones report a drive that fails, whose log is then the one to publish
  report=$("$smartctl" --json --info --attributes "$drive") || status=$?
  if [ $((status & 7)) -ne 0 ]; then
    echo "nvme-health: smartctl could not read $drive, exit $status" >&2
    exit 1
  fi
  printf '%s\n' "$report" >> "$reports"
done
if [ "$found" -lt "$DRIVE_COUNT" ]; then
  echo "nvme-health: found $found of $DRIVE_COUNT NVMe drives" >&2
  exit 1
fi

tmp=$(mktemp -p "$TEXTFILE_DIR" .nvme_health.XXXXXX)
trap 'rm -f "$reports" "$tmp"' EXIT
jq --raw-output --slurp --argjson now "$(date +%s)" '
  def number: if type == "number" then . else error("a health field is missing") end;
  def metric($name; $type; $help; value):
    "# HELP \($name) \($help)",
    "# TYPE \($name) \($type)",
    (.[] | "\($name){serial=\"\(.serial_number // error("a serial number is missing"))\"} \(.nvme_smart_health_information_log | value | number)");
  metric("nvme_health_life_used_ratio"; "gauge"; "The share of its rated life that the drive has used. It can pass 1."; .percentage_used / 100),
  metric("nvme_health_available_spare_ratio"; "gauge"; "The share of its spare blocks that the drive has left."; .available_spare / 100),
  metric("nvme_health_critical_warning"; "gauge"; "The bits of the drive that report a critical warning, 0 for none."; .critical_warning),
  metric("nvme_health_media_errors_total"; "counter"; "Times the drive found data that it could not correct."; .media_errors),
  "# HELP nvme_health_last_check_timestamp_seconds When every drive was last read.",
  "# TYPE nvme_health_last_check_timestamp_seconds gauge",
  "nvme_health_last_check_timestamp_seconds \($now)"
' "$reports" > "$tmp"
chmod 0644 "$tmp"
mv "$tmp" "$TEXTFILE_DIR/nvme_health.prom"
