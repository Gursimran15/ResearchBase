import net, { type Socket } from 'node:net';

/**
 * The listener for an AI application on this computer (ADR 0051 §1): a Windows named pipe, or a Unix socket in a folder
 * only this user may open. It is not a network port, and it sends nothing by itself: what crosses it is decided by the
 * session that takes each connection (`mcp/serve.ts`). A name in use is never joined: listening fails, and the caller
 * takes a new name.
 */
export interface PipeListener {
  close(): Promise<void>;
  connections(): number;
}

export async function listenOnPipe(pipe: string, onSocket: (socket: Socket) => void, most: number): Promise<PipeListener> {
  const open = new Set<Socket>();
  const server = net.createServer({ pauseOnConnect: false }, (socket) => {
    // One more than allowed is closed at once, before a byte is read.
    if (open.size >= most) { socket.destroy(); return; }
    open.add(socket);
    socket.on('close', () => open.delete(socket));
    onSocket(socket);
  });
  await new Promise<void>((ok, fail) => {
    server.once('error', fail);
    server.listen(pipe, ok);
  });
  return {
    connections: () => open.size,
    close: () => new Promise<void>((ok) => {
      for (const s of open) s.destroy();
      server.close(() => ok());
    }),
  };
}
