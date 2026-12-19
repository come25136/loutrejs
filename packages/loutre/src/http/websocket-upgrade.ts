/** Checks whether a request is a WebSocket upgrade request. Does not validate the whole handshake. */
export function isWebSocketUpgrade(request: Request): boolean {
  return request.headers.get('upgrade')?.toLowerCase() === 'websocket'
}
