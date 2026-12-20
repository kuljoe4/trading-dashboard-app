import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { MomentumException } from './exceptions';
import { sanitize } from './logger';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  constructor(private readonly httpAdapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const { httpAdapter } = this.httpAdapterHost;

    const ctx = host.switchToHttp();

    const rawErrStatus =
      exception && typeof exception === 'object'
        ? Number((exception as any).status ?? (exception as any).statusCode)
        : NaN;
    const isClientTransportError =
      !(exception instanceof HttpException) &&
      Number.isInteger(rawErrStatus) &&
      rawErrStatus >= 400 &&
      rawErrStatus < 500;

    const httpStatus =
      exception instanceof HttpException
        ? exception.getStatus()
        : isClientTransportError
          ? rawErrStatus
          : HttpStatus.INTERNAL_SERVER_ERROR;

    let message: any = 'Internal server error';
    if (exception instanceof HttpException) {
      const response = exception.getResponse();
      message = (typeof response === 'object' && (response as any).message) ? (response as any).message : exception.message;
    } else if (isClientTransportError && exception instanceof Error) {
      message = exception.message || 'Bad request';
    } else if (exception instanceof Error) {
      message = 'Internal server error';
    }

    const responseBody: any = {
      statusCode: httpStatus,
      timestamp: new Date().toISOString(),
      path: httpAdapter.getRequestUrl(ctx.getRequest()),
      // SENTINEL: Prevent sensitive data leakage by forcing a generic message for 5xx errors
      // and sanitizing non-500 response messages to prevent accidental credential/key leakage to clients.
      message: httpStatus >= 500 ? 'Internal server error' : sanitize(message),
    };

    if (exception instanceof MomentumException) {
      responseBody.code = exception.code;
    }

    // Audit Item 33: Log full stack trace for unhandled exceptions
    if (httpStatus >= 500) {
      // SENTINEL: Sanitize the exception object to mask any sensitive data in custom properties
      const sanitizedException = sanitize(exception);
      const logBody = (sanitizedException && typeof sanitizedException === 'object')
        ? (sanitizedException.stack || JSON.stringify(sanitizedException))
        : String(sanitizedException);
      this.logger.error(`Unhandled Exception (${httpAdapter.getRequestUrl(ctx.getRequest())}): ${logBody}`);
    } else {
      // SENTINEL: Sanitize detailed messages to prevent accidental leakage of sensitive inputs
      const detailedMessage = typeof message === 'object' ? JSON.stringify(sanitize(message)) : sanitize(message);
      this.logger.warn(`HTTP Exception (${httpStatus}) [${httpAdapter.getRequestUrl(ctx.getRequest())}]: ${detailedMessage}`);
    }

    httpAdapter.reply(ctx.getResponse(), responseBody, httpStatus);
  }
}
