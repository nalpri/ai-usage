import type { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';

export const connectMcpStdio = async (server: McpServer): Promise<void> => {
  await server.connect(new StdioServerTransport());
};
