/**
 * A TCP proxy in front of the API under test. The apps talk to it, so a journey can take the API
 * away (connections are refused, as when it is down) or lose one response: the request reaches the
 * API and is carried out, and the app never hears the answer. No product code knows about it.
 */
import { connect, createServer, type Server, type Socket } from 'node:net';

export class ApiProxy {
  private server: Server | undefined;
  private readonly sockets = new Set<Socket>();
  private lose: string | undefined;
  lost = 0;
  private readonly port: number;
  private readonly targetPort: number;

  constructor(port: number, targetPort: number) {
    this.port = port;
    this.targetPort = targetPort;
  }

  /** The response of the next request starting with `requestLine` is lost. */
  loseNext(requestLine: string): void {
    this.lose = `${requestLine} HTTP/1.1\r\n`;
  }

  async start(): Promise<void> {
    if (this.server) return;
    const server = createServer((client) => {
      const upstream = connect(this.targetPort, '127.0.0.1');
      let losing = false;
      this.sockets.add(client).add(upstream);
      client.on('data', (chunk) => {
        if (this.lose && chunk.includes(this.lose)) {
          this.lose = undefined;
          losing = true;
        }
        upstream.write(chunk);
      });
      upstream.on('data', (chunk) => {
        if (!losing) return void client.write(chunk);
        // The API has answered, so the request is done; the app only sees a dropped connection.
        this.lost += 1;
        client.destroy();
        upstream.destroy();
      });
      for (const [socket, other] of [
        [client, upstream],
        [upstream, client],
      ] as const) {
        socket.on('end', () => other.end());
        socket.on('error', () => other.destroy());
        socket.on('close', () => this.sockets.delete(socket));
      }
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, '127.0.0.1', resolve);
    });
    this.server = server;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = undefined;
    const closed = new Promise((resolve) => server.close(resolve));
    for (const socket of this.sockets) socket.destroy();
    await closed;
  }
}
