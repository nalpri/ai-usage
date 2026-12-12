import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { CallToolResult, ListToolsResult, McpServer } from '@modelcontextprotocol/server';

/**
 * Test support for compositions of the adapter's server: one MCP client connected to one server
 * over the SDK's in-memory transport, as a stdio client would be. Keeps the SDK a dependency of the
 * adapter alone; the apps that compose the server test through this seam.
 */

export interface InMemoryMcpClientInfo {
  readonly name: string;
  readonly version?: string;
}

export interface InMemoryMcpClient {
  /** Invalid input is a result with `isError: true`; an unknown tool rejects with the SDK's protocol error. */
  readonly callTool: (name: string, args: Record<string, unknown>) => Promise<CallToolResult>;
  /** Closes the client, then the server. */
  readonly close: () => Promise<void>;
  readonly instructions: () => string | undefined;
  readonly listTools: () => Promise<ListToolsResult['tools']>;
}

export const connectInMemoryMcpClient = async (
  server: McpServer,
  clientInfo: InMemoryMcpClientInfo,
): Promise<InMemoryMcpClient> => {
  const client = new Client({ name: clientInfo.name, version: clientInfo.version ?? '0.1.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    callTool: (name, args) => client.callTool({ arguments: args, name }),
    close: async () => {
      await client.close();
      await server.close();
    },
    instructions: () => client.getInstructions(),
    listTools: async () => (await client.listTools()).tools,
  };
};
