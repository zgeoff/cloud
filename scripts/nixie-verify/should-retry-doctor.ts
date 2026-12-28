export interface DoctorTry {
  readonly exitCode: number;

  // counts from 1
  readonly attempt: number;
  readonly tries: number;
}

export function shouldRetryDoctor(doctorTry: Readonly<DoctorTry>): boolean {
  return doctorTry.exitCode !== 0 && doctorTry.attempt < doctorTry.tries;
}
