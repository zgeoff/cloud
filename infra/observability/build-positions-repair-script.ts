// Alloy saves a position only with a line it reads, and when it stops, so a log the kubelet
// replaced while Alloy was down can hold a position past its size, and Alloy would skip the new
// file's start. The script sets each such position back to 0.
export function buildPositionsRepairScript(positionsFile: string): string {
  return `if [ -s ${positionsFile} ]; then
  {
    while IFS= read -r line; do
      case "$line" in
        '  ? path: '*)
          path="\${line#'  ? path: '}"
          printf '%s\\n' "$line"
          ;;
        '  : '*)
          position="\${line#'  : '}"
          position="\${position#'"'}"
          position="\${position%'"'}"
          if [ -f "$path" ] && [ "$(stat -c %s "$path")" -lt "$position" ]; then
            position=0
          fi
          printf '  : "%s"\\n' "$position"
          ;;
        *) printf '%s\\n' "$line" ;;
      esac
    done < ${positionsFile}
  } > ${positionsFile}.new
  mv ${positionsFile}.new ${positionsFile}
fi
`;
}
