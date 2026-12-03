// The keys of nixie's Secret and the name of its API port, as the pinned @heynixie/pulumi-k8s release
// names them: the sandbox image Job mounts a copy of the Secret, and the verify access reads the port
export const nixieSecretsFileKey = 'secrets.yaml';
export const nixieAgeKeyKey = 'age-key.txt';
export const nixieConfigKey = 'config.yaml';
export const nixieServicePortName = 'http';
