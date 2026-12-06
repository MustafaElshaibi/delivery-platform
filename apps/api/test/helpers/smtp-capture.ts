import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';

export interface CapturedMail {
  to: string;
  /** Headers and every decoded body part. */
  content: string;
}

function decode(raw: string): string {
  const decoded = raw.split(/\r\n--[^\r\n]+/).map((part) => {
    const at = part.indexOf('\r\n\r\n');
    const body = part.slice(at + 4);
    if (/content-transfer-encoding: base64/i.test(part)) {
      return Buffer.from(body, 'base64').toString('utf8');
    }
    if (/content-transfer-encoding: quoted-printable/i.test(part)) {
      const bytes = body
        .replace(/=\r\n/g, '')
        .replace(/=([0-9A-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
      return Buffer.from(bytes, 'latin1').toString('utf8');
    }
    return body;
  });
  return decoded.join('\n');
}

/**
 * A minimal SMTP server on a free local port that keeps what it receives. `refuse(address, code)`
 * answers the next recipient command for that address with the given reply code.
 */
export class SmtpCapture {
  readonly mails: CapturedMail[] = [];
  private readonly refusals = new Map<string, number[]>();
  private readonly sockets = new Set<Socket>();
  private server: Server | undefined;

  refuse(address: string, ...codes: number[]): void {
    this.refusals.set(address, codes);
  }

  to(address: string): CapturedMail[] {
    return this.mails.filter((m) => m.to === address);
  }

  async start(): Promise<number> {
    this.server = createServer((socket) => this.serve(socket));
    await new Promise<void>((resolve) => this.server?.listen(0, '127.0.0.1', resolve));
    return (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    await new Promise((resolve) => this.server?.close(resolve));
  }

  private serve(socket: Socket): void {
    this.sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => this.sockets.delete(socket));
    let buffer = '';
    let data: string | undefined;
    let to = '';
    const say = (line: string) => socket.write(`${line}\r\n`);
    say('220 capture ready');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1');
      let end: number;
      while ((end = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data !== undefined) {
          if (line === '.') {
            this.mails.push({ to, content: decode(data) });
            data = undefined;
            say('250 queued');
          } else {
            data += `${line.replace(/^\./, '')}\r\n`;
          }
        } else if (/^RCPT TO:/i.test(line)) {
          to = /<([^>]*)>/.exec(line)?.[1] ?? '';
          const refusal = this.refusals.get(to)?.shift();
          say(refusal ? `${refusal.toString()} refused` : '250 ok');
        } else if (/^DATA/i.test(line)) {
          data = '';
          say('354 go on');
        } else if (/^QUIT/i.test(line)) {
          say('221 bye');
          socket.end();
        } else {
          say('250 ok');
        }
      }
    });
  }
}
