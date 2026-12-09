let accessHandle: FileSystemSyncAccessHandle | null = null;
let writeOffset = 0;
let totalFrames = 0;

self.onmessage = async (event: MessageEvent) => {
  const msg = event.data;
  if (msg.type === 'open') {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('spike-capture-tmp', { create: true });
    const fh = await dir.getFileHandle(msg.name, { create: true });
    accessHandle = await fh.createSyncAccessHandle();
    accessHandle.truncate(0);
    // Reserve 44-byte WAV header
    const header = new Uint8Array(44);
    accessHandle.write(header, { at: 0 });
    writeOffset = 44;
    totalFrames = 0;
    self.postMessage({ type: 'opened' });
  } else if (msg.type === 'chunk') {
    if (!accessHandle) return;
    const bytes = new Uint8Array(msg.buffer);
    accessHandle.write(bytes, { at: writeOffset });
    writeOffset += bytes.byteLength;
    totalFrames += bytes.byteLength / 4; // stereo int16
  } else if (msg.type === 'close') {
    if (accessHandle) {
      // Write WAV header
      const dataSize = writeOffset - 44;
      const view = new DataView(new ArrayBuffer(44));
      const writeStr = (off: number, s: string) => {
        for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
      };
      writeStr(0, 'RIFF');
      view.setUint32(4, 36 + dataSize, true);
      writeStr(8, 'WAVE');
      writeStr(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 2, true);
      view.setUint32(24, 48000, true);
      view.setUint32(28, 48000 * 4, true);
      view.setUint16(32, 4, true);
      view.setUint16(34, 16, true);
      writeStr(36, 'data');
      view.setUint32(40, dataSize, true);
      accessHandle.write(new Uint8Array(view.buffer), { at: 0 });
      accessHandle.flush();
      accessHandle.close();
      accessHandle = null;
    }
    self.postMessage({ type: 'closed', totalBytes: writeOffset, totalFrames });
  }
};
