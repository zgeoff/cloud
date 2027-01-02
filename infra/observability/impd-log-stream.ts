// impd logs to journald through imp-host.service; it exports no metrics (no OTLP)
export const impdLogStream = '{job="journal", host="geoffcloud-ovh", unit="imp-host.service"}';
