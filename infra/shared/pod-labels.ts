// the backup jobs beside these pods carry none of these labels, so they stay refused
export const podLabels = {
  atcGateway: { app: 'atc-gateway' },
  atcDaemonProbe: { app: 'atc-daemon-probe' },
  boxxyServer: { app: 'boxxy-server' },
  impHealthProbe: { app: 'imp-health-probe' },
  cloudflared: { app: 'cloudflared' },
  nixie: { app: 'nixie' },
  nixieSandboxImages: { app: 'nixie-sandbox-images' },
  stickybeak: { app: 'stickybeak' },
} as const;
