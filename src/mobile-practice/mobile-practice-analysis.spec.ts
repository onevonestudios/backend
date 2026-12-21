import { MobilePracticeSession } from '@prisma/client';
import axios from 'axios';
import { OllamaVisionService } from '../match-proof/ollama-vision.service';
import {
  assessRecording,
  comparePractice,
  practicePrompt,
} from './mobile-practice-analysis';
import * as media from './mobile-practice-analysis-media';
import { MobilePracticeAnalysisService } from './mobile-practice-analysis.service';

const report = { goalsA: 1, goalsB: 0 };
const session: MobilePracticeSession = {
  id: 'pilot',
  createdAt: new Date(0),
  submittedAt: new Date(300000),
  readyA: true,
  readyB: true,
  dismissedA: false,
  dismissedB: false,
  invite: null,
  uploadId: '1'.repeat(64),
  sha256: '2'.repeat(64),
  uploadedBytes: 512,
  playerAId: 'a',
  playerBId: 'b',
  recorderId: 'b',
  nameA: 'Alpha',
  nameB: 'Bravo',
  challenge: 'DEADC0DE',
  duplicate: false,
  reportA: report,
  reportB: report,
  consentA: true,
  consentB: true,
  startedAt: new Date(0),
  endedAt: new Date(300000),
  expiresAt: new Date(Date.now() + 600000),
  totalBytes: 512,
  analysis: null,
};
const offsets = [0, 5, 15, 60, 120, 180, 240, 299];
const read = {
  mode: 'FC_MOBILE_H2H',
  issues: [],
  confidence: 0.99,
  home: null,
  leftName: 'Bravo',
  rightName: 'Alpha',
  broadcaster: 'LEFT',
  leftKit: null,
  rightKit: null,
  challenge: 'DEADC0DE',
  challengeIndex: 0,
  lobbyIndex: 1,
  frames: [0, 15, 35, 55, 70, 90].map((minute, i) => ({
    index: i + 2,
    minute,
    left: 0,
    right: Number(i > 2),
    phase: i === 0 ? 'KICKOFF' : i === 5 ? 'FT' : 'PLAY',
  })),
};
const assess = (changes = {}) =>
  assessRecording(session, { ...read, ...changes }, offsets, 300);
afterEach(() => jest.restoreAllMocks());

it('maps the recorder on the left to B without giving vision the answers', () => {
  expect(practicePrompt(offsets)).not.toMatch(/DEADC0DE|Alpha|Bravo/);
  expect(comparePractice(session, assess())).toMatchObject({
    authoritative: false,
    status: 'CONSISTENT',
    flags: [],
    evidence: { score: report },
  });
});

it.each([
  { challenge: 'ABCDEF12' },
  { challengeIndex: 3 },
  { lobbyIndex: null },
  { mode: 'WRONG_MODE' },
  { confidence: 0.8 },
  { issues: ['EDIT'] },
  { leftName: null },
  { rightName: 'Other' },
  { broadcaster: 'RIGHT' },
  { frames: read.frames.slice(0, -1) },
  { frames: read.frames.filter((f) => f.index !== 4) },
  { frames: read.frames.map((f) => ({ ...f, minute: 0 })) },
])('fails closed on ambiguous recording %#', (changes) => {
  expect(comparePractice(session, assess(changes))).toMatchObject({
    status: 'INCONCLUSIVE',
    evidence: { score: null },
  });
});

it('flags duplicate evidence, missing reports and contradictions', () => {
  expect(
    comparePractice({ ...session, reportB: null, duplicate: true }, assess())
      .flags,
  ).toEqual(['REPORTS_MISSING', 'DUPLICATE']);
  expect(
    comparePractice({ ...session, reportB: { goalsA: 0, goalsB: 1 } }, assess())
      .flags,
  ).toEqual(['REPORT_DISAGREEMENT', 'SCORE_DISAGREEMENT']);
});

it('rejects oversized recordings before invoking a decoder', async () => {
  await expect(
    media.samplePractice('/private', 512 * 1024 ** 2 + 1),
  ).rejects.toThrow('INVALID_SIZE');
});

it('pins inference to loopback with redirects and proxies disabled', async () => {
  const post = jest
    .spyOn(axios, 'post')
    .mockResolvedValue({ data: { message: { content: '{}' } } });
  const config = {
    VOD_SCORE_OLLAMA_BASE_URL: 'https://example.org',
    VOD_SCORE_AGENT_ENABLED: true,
    VOD_SCORE_AGENT_PROVIDER: 'auto',
    VOD_SCORE_OLLAMA_MODEL: 'qwen2.5vl:7b',
  };
  const vision = new OllamaVisionService({
    get: (key) => config[key],
  } as never);
  await expect(vision.reviewPrivateFrames('', [])).rejects.toThrow(
    'LOCAL_VISION_REQUIRED',
  );
  expect(post).not.toHaveBeenCalled();
  config.VOD_SCORE_OLLAMA_BASE_URL = 'http://localhost:11434';
  await vision.reviewPrivateFrames('', []);
  expect(post).toHaveBeenCalledWith(
    'http://127.0.0.1:11434/api/chat',
    expect.anything(),
    expect.objectContaining({ maxRedirects: 0, proxy: false }),
  );
});

describe('practice worker', () => {
  beforeEach(() => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      FC_MOBILE_PRACTICE: 'true',
      FC_MOBILE_PRACTICE_USER_IDS: 'a,b',
    });
  });
  function worker() {
    const findFirst = jest.fn().mockResolvedValue(session);
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const getVideoPath = jest.fn().mockResolvedValue('/private');
    const reviewPrivateFrames = jest.fn().mockResolvedValue(read);
    const service = new MobilePracticeAnalysisService(
      { mobilePracticeSession: { findFirst, updateMany } } as never,
      { getVideoPath } as never,
      { reviewPrivateFrames } as never,
    );
    return {
      findFirst,
      updateMany,
      getVideoPath,
      reviewPrivateFrames,
      service,
    };
  }
  it('claims only submitted and consented sessions and writes only analysis', async () => {
    const w = worker();
    jest
      .spyOn(media, 'samplePractice')
      .mockResolvedValue({ frames: [], offsets, duration: 300 });
    await w.service.processNext();
    expect(w.findFirst.mock.calls[0][0].where).toMatchObject({
      submittedAt: { not: null },
      consentA: true,
      consentB: true,
      expiresAt: { gt: expect.any(Date) },
    });
    expect(w.getVideoPath).toHaveBeenCalledWith('pilot');
    const data = w.updateMany.mock.calls[1][0].data;
    expect(Object.keys(data)).toEqual(['analysis']);
    expect(data.analysis.status).toBe('CONSISTENT');
    expect(JSON.stringify(data)).not.toMatch(/DEADC0DE|Alpha|Bravo|private/);
    w.findFirst.mockResolvedValue({ ...session, duplicate: true, ...data });
    await w.service.processNext();
    expect(w.updateMany.mock.calls[2][0].data.analysis.flags).toEqual([
      'DUPLICATE',
    ]);
    expect(w.reviewPrivateFrames).toHaveBeenCalledTimes(1);
  });
  it('skips lost claims and bounds failed retries without saving errors', async () => {
    const w = worker();
    w.updateMany.mockResolvedValueOnce({ count: 0 });
    await w.service.processNext();
    expect(w.getVideoPath).not.toHaveBeenCalled();
    w.getVideoPath.mockRejectedValue(new Error('/private'));
    await w.service.processNext();
    w.findFirst.mockResolvedValue({
      ...session,
      analysis: w.updateMany.mock.calls[1][0].data.analysis,
    });
    await w.service.processNext();
    expect(w.getVideoPath).toHaveBeenCalledTimes(2);
    expect(w.updateMany.mock.calls[3][0].data.analysis).toMatchObject({
      status: 'INCONCLUSIVE',
      flags: ['ANALYSIS_UNAVAILABLE'],
    });
  });
});
