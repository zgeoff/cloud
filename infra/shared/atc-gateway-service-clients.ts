export const atcGatewayServiceClients = ['boxxy', 'nixie'] as const;

export type ATCGatewayServiceClient = (typeof atcGatewayServiceClients)[number];

export const atcGatewayServiceClientScopes = {
  boxxy: ['read', 'spawn', 'message', 'kill'],
  nixie: ['read', 'spawn', 'message', 'kill'],
} as const satisfies Record<ATCGatewayServiceClient, readonly string[]>;
