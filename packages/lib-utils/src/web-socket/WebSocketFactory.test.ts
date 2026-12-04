import { applyConfigSubProtocols, createURL } from './utils';
import { WebSocketFactory, WebSocketState } from './WebSocketFactory';

jest.mock('./utils', () => ({
  applyConfigSubProtocols: jest.fn(),
  createURL: jest.fn(),
}));

test.each([false, true])(
  'destroy prevents a pending connection (reconnect: %s)',
  async (reconnect) => {
    jest.useFakeTimers();
    const socket = { close: jest.fn(), onclose: jest.fn<void, [CloseEvent]>() };
    const constructor = jest
      .spyOn(window, 'WebSocket')
      .mockImplementation(() => socket as unknown as WebSocket);
    jest.mocked(createURL).mockResolvedValue('ws://localhost');
    let resolveSettings!: (protocols: string[]) => void;
    const pendingSettings = new Promise<string[]>((resolve) => {
      resolveSettings = resolve;
    });
    if (reconnect) {
      jest.mocked(applyConfigSubProtocols).mockResolvedValueOnce([]);
    }
    jest.mocked(applyConfigSubProtocols).mockReturnValueOnce(pendingSettings);

    try {
      const factory = new WebSocketFactory('watch', { path: '/', reconnect: true });
      await jest.advanceTimersByTimeAsync(0);
      if (reconnect) {
        socket.onclose(new CloseEvent('close'));
        await jest.advanceTimersByTimeAsync(0);
      }
      expect(applyConfigSubProtocols).toHaveBeenCalledTimes(reconnect ? 2 : 1);

      factory.destroy();
      resolveSettings([]);
      await jest.advanceTimersByTimeAsync(0);

      expect(constructor).toHaveBeenCalledTimes(reconnect ? 1 : 0);
      expect(factory.getState()).toBe(WebSocketState.DESTROYED);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      constructor.mockRestore();
      jest.useRealTimers();
    }
  },
);
