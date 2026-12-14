import React, { useMemo } from 'react';
import { View } from 'react-native';
import QRCode from 'qrcode';
import Svg, { Rect } from 'react-native-svg';

interface QrCodeSvgProps {
  value: string;
  size?: number;
}

export function QrCodeSvg({ value, size = 168 }: QrCodeSvgProps) {
  const modules = useMemo(() => {
    try {
      const qr = QRCode.create(value || 'dong', { errorCorrectionLevel: 'M' });
      const count = qr.modules.size;
      const cells: { x: number; y: number }[] = [];
      for (let r = 0; r < count; r++) {
        for (let c = 0; c < count; c++) {
          if (qr.modules.get(r, c)) {
            cells.push({ x: c, y: r });
          }
        }
      }
      return { count, cells };
    } catch {
      return { count: 1, cells: [] };
    }
  }, [value]);

  const quiet = 2;
  const totalUnits = modules.count + quiet * 2;
  const cellSize = size / totalUnits;

  return (
    <View
      style={{
        backgroundColor: '#FFFFFF',
        padding: 10,
        borderRadius: 16,
      }}>
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <Rect x={0} y={0} width={size} height={size} fill="#FFFFFF" />
        {modules.cells.map((cell, idx) => (
          <Rect
            key={idx}
            x={(cell.x + quiet) * cellSize}
            y={(cell.y + quiet) * cellSize}
            width={cellSize + 0.15}
            height={cellSize + 0.15}
            fill="#050505"
          />
        ))}
      </Svg>
    </View>
  );
}
