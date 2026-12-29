export const lokiValues = {
  deploymentMode: 'SingleBinary',
  loki: {
    auth_enabled: false,
    commonConfig: { replication_factor: 1 },
    storage: { type: 'filesystem' },
    schemaConfig: {
      configs: [
        {
          from: '2026-10-01',
          store: 'tsdb',
          object_store: 'filesystem',
          schema: 'v13',
          index: { prefix: 'index_', period: '24h' },
        },
      ],
    },
    limits_config: {
      retention_period: '720h',

      // bounds the volume's disk use, at about twice the busiest hour Alloy read from pod logs in
      // November 2026 (7.8 KB/s), so the usual load never waits behind 429s
      ingestion_rate_mb: 0.016,

      // lets one push carry a restart's backlog instead of waiting out 429s at that rate
      ingestion_burst_size_mb: 64,

      // Loki refuses a filtered search or a count that would read more. A 30-day search of every
      // stream reads about 2.2 GB, and one ran Loki out of memory in December 2026
      max_query_bytes_read: '500MB',
    },
    compactor: { retention_enabled: true, delete_request_store: 'filesystem' },
  },
  singleBinary: {
    replicas: 1,
    persistence: { size: '20Gi' },
    resources: { requests: { cpu: '50m', memory: '128Mi' }, limits: { memory: '384Mi' } },

    // Loki exempts a log read with no line filter from the limit on bytes, so the garbage collector
    // works harder near the memory limit. Three 30-day searches at once then peaked at 280 MiB,
    // where one ran Loki out of memory without it
    extraEnv: [{ name: 'GOMEMLIMIT', value: '300MiB' }],
  },
  read: { replicas: 0 },
  write: { replicas: 0 },
  backend: { replicas: 0 },
  chunksCache: { enabled: false },
  resultsCache: { enabled: false },
  gateway: { enabled: false },
  lokiCanary: { enabled: false },
  test: { enabled: false },
};
