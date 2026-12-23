
"""OpenAI TTS, chunking text longer than one request allows (up to 15,000 chars)."""

import httpx
from openai import OpenAI
import os
from typing import Optional, List
import re
from dotenv import load_dotenv

load_dotenv()


_UNESCAPED_PIPE = re.compile(r'(?<!\\)\|')
_DELIMITER_CELL = re.compile(r':?-+:?')
_STRAY_DELIMITER_CELL = re.compile(r':?-{3,}:?')


def _split_cells(line: str) -> List[str]:
    row = line.strip(' \t\r')
    if row.startswith('|'):
        row = row[1:]
    if row.endswith('|') and not row.endswith('\\|'):
        row = row[:-1]
    return [cell.replace('\\|', '|').strip(' \t\r') for cell in _UNESCAPED_PIPE.split(row)]


def _is_delimiter_row(line: str, width: int) -> bool:
    cells = _split_cells(line)
    return (bool(_UNESCAPED_PIPE.search(line)) and len(cells) == width
            and all(_DELIMITER_CELL.fullmatch(cell) for cell in cells))


def _speak_tables(text: str) -> str:
    """Each value is spoken with its column's name, or the listener can't tell TCP's from UDP's."""
    lines = text.split('\n')
    out: List[str] = []
    headers: Optional[List[str]] = None
    skip = False
    for i, line in enumerate(lines):
        if skip:
            skip = False
            continue
        if not _UNESCAPED_PIPE.search(line):
            headers = None
            out.append(line)
            continue
        cells = _split_cells(line)
        stray = all(_STRAY_DELIMITER_CELL.fullmatch(cell) for cell in cells)
        if headers is None:
            if i + 1 < len(lines) and _is_delimiter_row(lines[i + 1], len(cells)):
                headers, skip = cells, True
                continue
            if stray:
                continue
            if not re.match(r'[ \t]*\|', line):
                out.append(line)
                continue
        if not any(cells):
            continue
        spoken = []
        for n, cell in enumerate(cells):
            value = ('' if not cell or re.fullmatch(r'-+', cell) else re.sub(r'\.+$', '', cell)) or 'none'
            label = headers[n] if headers and n < len(headers) else ''
            spoken.append(f"{label}: {value}" if label else value)
        out.append('. '.join(spoken) + '.')
    return '\n'.join(out)


def _hard_split(chunk: str, max_size: int) -> List[str]:
    pieces: List[str] = []
    while len(chunk) > max_size:
        cut = chunk.rfind(' ', 0, max_size)
        cut = cut if cut > 0 else max_size
        pieces.append(chunk[:cut].strip())
        chunk = chunk[cut:].strip()
    pieces.append(chunk)
    return pieces


class VettanTTS:
    
    VOICES = {
        'nova': 'Female, warm, friendly',
        'alloy': 'Neutral, balanced',
        'echo': 'Male, clear',
        'fable': 'British, expressive',
        'onyx': 'Deep, authoritative',
        'shimmer': 'Female, energetic'
    }
    
    DEFAULT_VOICE = "nova"
    
    MAX_CHARS_PER_REQUEST = 4096  # OpenAI's hard limit
    SAFE_CHUNK_SIZE = 3900
    RECOMMENDED_MAX = 15000  # ~10 min audio
    
    def __init__(self):
        api_key = os.getenv("OPENAI_API_KEY")
        if not api_key:
            raise ValueError("OPENAI_API_KEY required")
        
        self.client = OpenAI(api_key=api_key, timeout=httpx.Timeout(60.0, connect=5.0), max_retries=0)
        print("✅ TTS initialized")
    
    def generate_audio(
        self,
        text: str,
        voice: str = DEFAULT_VOICE,
        model: str = "tts-1"
    ) -> Optional[bytes]:
        """Generate audio, chunking and concatenating past one request's limit."""
        try:
            original_length = len(text)

            if len(text) > self.RECOMMENDED_MAX:
                print(f"⚠️ Report is {len(text):,} chars - truncating to {self.RECOMMENDED_MAX:,} for reasonable listening time")
                text = text[:self.RECOMMENDED_MAX] + " ...End of report. Download the full text to read complete content."

            print(f"📝 Generating audio for {len(text):,} characters...")

            if len(text) <= self.SAFE_CHUNK_SIZE:
                return self._generate_single(text, voice, model)

            print(f"📦 Text exceeds single request limit - using chunked generation")
            return self._generate_chunked(text, voice, model)
            
        except Exception as e:
            print(f"❌ TTS error: {e}")
            return None
    
    def _generate_single(self, text: str, voice: str, model: str) -> Optional[bytes]:
        print(f"🎵 Generating {len(text):,} chars with '{voice}'...")
        
        response = self.client.audio.speech.create(
            model=model,
            voice=voice,
            input=text,
            response_format="mp3"
        )
        
        audio_bytes = response.content
        print(f"✅ Generated {len(audio_bytes):,} bytes of audio")
        
        return audio_bytes if audio_bytes and len(audio_bytes) > 1000 else None
    
    def _generate_chunked(self, text: str, voice: str, model: str) -> Optional[bytes]:
        chunks = self._smart_chunk(text, max_size=self.SAFE_CHUNK_SIZE)

        print(f"📦 Split into {len(chunks)} chunks for generation")

        audio_parts: List[bytes] = []
        
        for i, chunk in enumerate(chunks, 1):
            print(f"🎵 Chunk {i}/{len(chunks)}: {len(chunk):,} chars...")
            
            try:
                response = self.client.audio.speech.create(
                    model=model,
                    voice=voice,
                    input=chunk,
                    response_format="mp3"
                )
                
                chunk_audio = response.content
                audio_parts.append(chunk_audio)
                print(f"   ✅ Generated {len(chunk_audio):,} bytes")
                
            except Exception as e:
                print(f"   ❌ Chunk {i} failed: {e}")
                if audio_parts:
                    print(f"   ⚠️ Returning partial audio ({i-1} chunks)")
                    break
                return None

        if not audio_parts:
            return None
        
        combined_audio = b''.join(audio_parts)
        print(f"✅ Combined {len(audio_parts)} chunks → {len(combined_audio):,} total bytes")
        print(f"🎉 Full audio ready! Estimated duration: ~{len(text)/200:.1f} minutes")
        
        return combined_audio
    
    def _smart_chunk(self, text: str, max_size: int) -> List[str]:
        """Split on paragraphs, then sentences when a paragraph is too long."""
        chunks: List[str] = []
        current_chunk = ""

        paragraphs = re.split(r'\n\n+', text)

        for para in paragraphs:
            para = para.strip()
            if not para:
                continue

            if len(current_chunk) + len(para) + 2 > max_size:
                if current_chunk:
                    chunks.append(current_chunk.strip())
                    current_chunk = ""

                if len(para) > max_size:
                    sentences = re.split(r'(?<=[.!?])\s+', para)
                    for sentence in sentences:
                        if len(current_chunk) + len(sentence) + 1 > max_size:
                            if current_chunk:
                                chunks.append(current_chunk.strip())
                            current_chunk = sentence
                        else:
                            current_chunk += " " + sentence if current_chunk else sentence
                else:
                    current_chunk = para
            else:
                current_chunk += "\n\n" + para if current_chunk else para

        if current_chunk:
            chunks.append(current_chunk.strip())

        return [piece for chunk in chunks for piece in _hard_split(chunk, max_size)]
    
    def prepare_text_for_speech(self, markdown_text: str, intro: bool = True) -> str:
        """Strip markdown so it reads naturally. Doesn't truncate."""
        text = re.sub(r'\r\n?', '\n', markdown_text)
        
        text = re.sub(r'^#+[ \t]+', '', text, flags=re.MULTILINE)
        text = re.sub(r'\[([^\]]+)\]\([^\)]+\)', r'\1', text)
        text = re.sub(r'\[Source:[^\]]+\]', '', text)
        text = re.sub(r'^[ \t]*[-*•][ \t]+', '', text, flags=re.MULTILINE)
        text = re.sub(r'```[^`]*```', '', text)
        text = re.sub(r'\*\*([^\*]+)\*\*', r'\1', text)
        text = re.sub(r'\*([^\*]+)\*', r'\1', text)
        text = re.sub(r'`([^`]+)`', r'\1', text)
        text = _speak_tables(text)

        # Keep paragraph breaks; chunking splits on them.
        text = re.sub(r'\n{3,}', '\n\n', text)
        text = re.sub(r'[ \t]+', ' ', text)

        body = text.strip(' \t\r\n')
        return f"Here is your Vettan AI research report. {body}" if intro else body
    
    def estimate_cost(self, text: str) -> float:
        char_count = min(len(text), self.RECOMMENDED_MAX)
        return (char_count / 1_000_000) * 15.0


_tts_instance = None


def get_tts() -> VettanTTS:
    global _tts_instance
    if _tts_instance is None:
        _tts_instance = VettanTTS()
    return _tts_instance
