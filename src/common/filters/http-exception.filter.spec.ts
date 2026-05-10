import { ArgumentsHost, BadRequestException, HttpException, HttpStatus } from '@nestjs/common';
import { z, ZodError } from 'zod';
import { HttpExceptionFilter } from './http-exception.filter';

function makeArgumentsHost(req: { method: string; url: string }) {
  let captured: { status: number; body: unknown } | undefined;
  const response = {
    status(code: number) {
      captured = { status: code, body: undefined };
      return this;
    },
    json(body: unknown) {
      if (captured) captured.body = body;
      return this;
    },
  };
  const host = {
    switchToHttp: () => ({
      getResponse: <T>() => response as unknown as T,
      getRequest: <T>() => req as unknown as T,
    }),
  } as unknown as ArgumentsHost;
  return { host, getCaptured: () => captured };
}

describe('HttpExceptionFilter', () => {
  let filter: HttpExceptionFilter;

  beforeEach(() => {
    filter = new HttpExceptionFilter();
    jest.spyOn(filter['logger'], 'error').mockImplementation(() => undefined);
  });

  it('passes through HttpException status and string message', () => {
    const { host, getCaptured } = makeArgumentsHost({ method: 'GET', url: '/api/v1/foo' });
    filter.catch(new BadRequestException('bad'), host);
    const captured = getCaptured()!;
    expect(captured.status).toBe(HttpStatus.BAD_REQUEST);
    expect((captured.body as any).message).toBe('bad');
  });

  it('flattens HttpException array message into single string + errors[]', () => {
    const { host, getCaptured } = makeArgumentsHost({ method: 'POST', url: '/api/v1/users' });
    filter.catch(
      new BadRequestException({ message: ['email must be valid', 'password too short'] }),
      host,
    );
    const captured = getCaptured()!;
    expect(captured.status).toBe(HttpStatus.BAD_REQUEST);
    expect((captured.body as any).message).toBe('email must be valid; password too short');
    expect((captured.body as any).errors).toEqual(['email must be valid', 'password too short']);
  });

  it('maps a raw ZodError to 400 with formatted issues (not 500)', () => {
    const schema = z.object({
      email: z.string().email(),
      message: z.string().min(1),
    });
    let err: ZodError | undefined;
    try {
      schema.parse({ email: 'not-an-email', message: '' });
    } catch (e) {
      err = e as ZodError;
    }
    expect(err).toBeInstanceOf(ZodError);

    const { host, getCaptured } = makeArgumentsHost({ method: 'POST', url: '/api/v1/contact' });
    filter.catch(err, host);
    const captured = getCaptured()!;

    expect(captured.status).toBe(HttpStatus.BAD_REQUEST);
    const body = captured.body as { message: string; errors: Array<{ path: string; message: string }> };
    expect(body.errors).toHaveLength(2);
    expect(body.errors.map((e) => e.path).sort()).toEqual(['email', 'message']);
    expect(body.message).toContain('email:');
    expect(body.message).toContain('message:');
  });

  it('falls back to 500 for unknown thrown values', () => {
    const { host, getCaptured } = makeArgumentsHost({ method: 'GET', url: '/api/v1/foo' });
    filter.catch(new Error('boom'), host);
    const captured = getCaptured()!;
    expect(captured.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
    expect((captured.body as any).message).toBe('boom');
  });
});
