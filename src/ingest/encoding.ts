/**
 * 编码探测与转码：值班登记表的真实形态里，纸质转录件多由 Excel 导出（GBK / GB18030），
 * 科室群导出又是 UTF-8；同一批文件里混着两种编码是常态，不是异常。
 *
 * 策略：先整份按 UTF-8 严格解码；失败则逐行试 UTF-8，仍失败按 GB18030 解码；
 * 两种都失败才报 ENC_UNKNOWN（并给出候选编码）。
 */

export type SourceEncoding = 'utf-8' | 'utf-8-bom' | 'gb18030';

export interface DecodedText {
  text: string;
  encoding: SourceEncoding;
  /** 以非 UTF-8 编码解码的行号（1 起） */
  recovered_lines: number[];
}

export class EncodingError extends Error {
  readonly code = 'ENC_UNKNOWN';
  constructor(message: string) {
    super(message);
    this.name = 'EncodingError';
  }
}

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

/** 按行切分字节缓冲，保留行尾信息（行号 1 起）。 */
function splitLines(buf: Buffer): Buffer[] {
  const lines: Buffer[] = [];
  let start = 0;
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i] === 0x0a) {
      lines.push(buf.subarray(start, i));
      start = i + 1;
    }
  }
  if (start < buf.length) lines.push(buf.subarray(start));
  return lines;
}

function decodeUtf8Strict(buf: Buffer): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(buf);
}

/**
 * 解码整份文件；混编文件按行降级到 GB18030。
 * 抛 EncodingError（ENC_UNKNOWN）表示某一行两种编码都不认。
 */
export function decodeText(buf: Buffer): DecodedText {
  let body = buf;
  let encoding: SourceEncoding = 'utf-8';
  if (body.length >= 3 && body.subarray(0, 3).equals(BOM)) {
    body = body.subarray(3);
    encoding = 'utf-8-bom';
  }

  try {
    return { text: decodeUtf8Strict(body), encoding, recovered_lines: [] };
  } catch {
    // 整份不是合法 UTF-8：逐行判定
  }

  const gbDecoder = new TextDecoder('gb18030', { fatal: true });
  const out: string[] = [];
  const recovered_lines: number[] = [];
  const rawLines = splitLines(body);

  rawLines.forEach((lineBuf, index) => {
    if (lineBuf.length === 0) {
      out.push('');
      return;
    }
    try {
      out.push(decodeUtf8Strict(lineBuf));
    } catch {
      try {
        out.push(gbDecoder.decode(lineBuf));
        recovered_lines.push(index + 1);
      } catch {
        throw new EncodingError(
          `第 ${index + 1} 行既不是合法 UTF-8 也不是合法 GB18030；` +
            `候选编码：UTF-8 / GBK / GB18030，请人工确认导出设置`,
        );
      }
    }
  });

  encoding = 'gb18030';
  return { text: out.join('\n'), encoding, recovered_lines };
}
