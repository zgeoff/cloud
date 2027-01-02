// The original OVH scrape has no host label. Keep its time series intact.
export const alertHost = '{{ with $labels.host }}{{ . }}{{ else }}geoffcloud-ovh{{ end }}';
