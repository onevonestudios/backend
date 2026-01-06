import { Injectable, ExecutionContext, UnauthorizedException, Logger } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { Observable } from 'rxjs';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  private readonly logger = new Logger(JwtAuthGuard.name);

  constructor(private reflector: Reflector) {
    super();
  }

  canActivate(context: ExecutionContext): boolean | Promise<boolean> | Observable<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    return super.canActivate(context);
  }

  handleRequest(err: any, user: any, info: any) {
    if (err) {
      this.logger.error(`JWT validation error: ${err.message}`, err.stack);
      throw err;
    }

    if (!user) {
      if (info) {
        this.logger.warn(`JWT validation failed: ${info.message || JSON.stringify(info)}`);
        if (info.name === 'TokenExpiredError') {
          throw new UnauthorizedException('Token has expired');
        }
        if (info.name === 'JsonWebTokenError') {
          throw new UnauthorizedException(`Invalid token: ${info.message}`);
        }
        if (info.name === 'NotBeforeError') {
          throw new UnauthorizedException('Token not active yet');
        }
        throw new UnauthorizedException(info.message || 'Invalid or expired token');
      }

      this.logger.warn('JWT validation failed: No user and no error info');
      throw new UnauthorizedException('Invalid or expired token');
    }

    return user;
  }
}

