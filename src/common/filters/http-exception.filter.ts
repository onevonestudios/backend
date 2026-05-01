import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';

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

