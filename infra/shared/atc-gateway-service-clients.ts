export const atcGatewayServiceClients = ['nixie'] as const;

export type ATCGatewayServiceClient = (typeof atcGatewayServiceClients)[number];

export const atcGatewayServiceClientScopes = {
  nixie: ['read', 'spawn', 'message', 'kill'],
} as const satisfies Record<ATCGatewayServiceClient, readonly string[]>;
