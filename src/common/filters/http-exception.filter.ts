import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { ZodError } from 'zod';

/**
 * Some controllers call `schema.parse()` directly on the request body instead
 * of going through `ZodValidationPipe`. Without normalisation those throws
 * surface here as a generic `Error` and the filter would emit `500 Internal
 * server error`. We treat them uniformly as `400 Bad Request` and project the
 * Zod issues into the same `{ message, errors[] }` shape the pipe produces, so
 * API consumers cannot tell which validation strategy a route uses.
 */
function isZodError(value: unknown): value is ZodError {
  return value instanceof ZodError;
}

function formatZodError(err: ZodError): {
  message: string;
  errors: Array<{ path: string; message: string }>;
} {
  const errors = err.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));
  const message =
    errors.length > 0
      ? errors
          .map((e) => (e.path ? `${e.path}: ${e.message}` : e.message))
          .join('; ')
      : 'Validation failed';
  return { message, errors };
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = 'Internal server error';
    let errors: unknown[] | undefined;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const exceptionResponse = exception.getResponse();
      
      if (typeof exceptionResponse === 'string') {
        message = exceptionResponse;
      } else if (typeof exceptionResponse === 'object' && exceptionResponse !== null) {
        const responseObj = exceptionResponse as Record<string, unknown>;
        const rawMsg = responseObj.message;
        if (Array.isArray(rawMsg)) {
          const asStrings = rawMsg.filter((m): m is string => typeof m === 'string');
          message = asStrings.length > 0 ? asStrings.join('; ') : message;
          errors = asStrings.length > 0 ? asStrings : undefined;
        } else if (typeof rawMsg === 'string') {
          message = rawMsg;
        }
        const extra = responseObj.errors;
        if (Array.isArray(extra) && extra.length > 0) {
          errors = extra as unknown[];
        }
      }
    } else if (isZodError(exception)) {
      status = HttpStatus.BAD_REQUEST;
      const formatted = formatZodError(exception);
      message = formatted.message;
      errors = formatted.errors;
    } else if (exception instanceof Error) {
      message = exception.message;
      this.logger.error(
        `Unhandled exception: ${exception.message}`,
        exception.stack,
        `${request.method} ${request.url}`,
      );
    }

    const errorResponse = {
      statusCode: status,
      timestamp: new Date().toISOString(),
      path: request.url,
      method: request.method,
      message,
      ...(errors && errors.length > 0 ? { errors } : {}),
    };

    this.logger.error(
      `${request.method} ${request.url} ${status} - ${message}`,
      JSON.stringify(errorResponse),
    );

    response.status(status).json(errorResponse);
  }
}

