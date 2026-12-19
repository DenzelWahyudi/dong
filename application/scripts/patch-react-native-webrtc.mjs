import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const baseDir = path.resolve(
  __dirname,
  '../node_modules/react-native-webrtc/android/src/main/java/com/oney/WebRTCModule',
);

const patches = [
  {
    file: path.join(baseDir, 'PeerConnectionObserver.java'),
    marker: 'int sendDataChannelMessage(String reactTag, byte[] data, boolean isBinary, long highWatermarkBytes)',
    anchor: `        ByteBuffer byteBuffer = ByteBuffer.wrap(byteArray);
        DataChannel.Buffer buffer = new DataChannel.Buffer(byteBuffer, type.equals("binary"));
        dcw.getDataChannel().send(buffer);
    }`,
    replacement: `        ByteBuffer byteBuffer = ByteBuffer.wrap(byteArray);
        DataChannel.Buffer buffer = new DataChannel.Buffer(byteBuffer, type.equals("binary"));
        dcw.getDataChannel().send(buffer);
    }

    int sendDataChannelMessage(String reactTag, byte[] data, boolean isBinary, long highWatermarkBytes) {
        DataChannelWrapper dcw = dataChannels.get(reactTag);
        if (dcw == null) {
            return -1;
        }
        DataChannel dc = dcw.getDataChannel();
        if (dc == null || dc.state() != DataChannel.State.OPEN) {
            return -1;
        }
        if (highWatermarkBytes > 0 && dc.bufferedAmount() > highWatermarkBytes) {
            return 0;
        }
        DataChannel.Buffer buffer = new DataChannel.Buffer(ByteBuffer.wrap(data), isBinary);
        return dc.send(buffer) ? 1 : 0;
    }`,
  },
  {
    file: path.join(baseDir, 'WebRTCModule.java'),
    marker: 'public int sendDataChannelMessage(int peerConnectionId, String reactTag, byte[] data, boolean isBinary, long highWatermarkBytes)',
    anchor: `            pco.dataChannelSend(reactTag, data, type);
        });
    }`,
    replacement: `            pco.dataChannelSend(reactTag, data, type);
        });
    }

    public int sendDataChannelMessage(int peerConnectionId, String reactTag, byte[] data, boolean isBinary, long highWatermarkBytes) {
        try {
            return ThreadUtils.submitToExecutor(() -> {
                PeerConnectionObserver pco = mPeerConnectionObservers.get(peerConnectionId);
                if (pco == null || pco.getPeerConnection() == null) {
                    return -1;
                }
                return pco.sendDataChannelMessage(reactTag, data, isBinary, highWatermarkBytes);
            }).get();
        } catch (Exception e) {
            return -1;
        }
    }`,
  },
];

let changedCount = 0;

for (const patch of patches) {
  if (!fs.existsSync(patch.file)) {
    throw new Error(`Missing target file for react-native-webrtc patch: ${patch.file}`);
  }
  const raw = fs.readFileSync(patch.file, 'utf8');
  if (raw.includes(patch.marker)) {
    continue;
  }
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const normalized = raw.replace(/\r\n/g, '\n');
  if (!normalized.includes(patch.anchor)) {
    throw new Error(
      `Failed to locate patch anchor in ${path.basename(patch.file)}. Check react-native-webrtc version compatibility.`,
    );
  }
  const updated = normalized.replace(patch.anchor, patch.replacement);
  fs.writeFileSync(patch.file, eol === '\r\n' ? updated.replace(/\n/g, '\r\n') : updated, 'utf8');
  changedCount += 1;
}

console.log(
  changedCount > 0
    ? `Patched react-native-webrtc DataChannel native sender (${changedCount} file(s) updated).`
    : 'react-native-webrtc DataChannel native sender patch already applied.',
);
