import {
  Injectable,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ExtractJwt } from 'passport-jwt';

/**
 * Runs JWT validation only when a token is present (header or `?token=`).
 * Lets the request through with no `req.user` when there is no token.
 * Invalid or expired tokens still yield 401 (same semantics as JwtAuthGuard).
 */
@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  private hasJwtInRequest(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    return (
      !!ExtractJwt.fromAuthHeaderAsBearerToken()(req) ||
      !!ExtractJwt.fromUrlQueryParameter('token')(req)
    );
  }

  canActivate(context: ExecutionContext): boolean | Promise<boolean> {
    if (!this.hasJwtInRequest(context)) {
      return true;
    }
    return super.canActivate(context) as Promise<boolean>;
  }

  handleRequest<TUser = unknown>(
    err: unknown,
    user: unknown,
    info: { name?: string; message?: string } | undefined,
    context: ExecutionContext,
  ): TUser {
    if (err) {
      throw err;
    }
    if (this.hasJwtInRequest(context)) {
      if (!user) {
        if (info?.name === 'TokenExpiredError') {
          throw new UnauthorizedException('Token has expired');
        }
        if (info?.name === 'JsonWebTokenError') {
          throw new UnauthorizedException(`Invalid token: ${info.message}`);
        }
        if (info?.name === 'NotBeforeError') {
          throw new UnauthorizedException('Token not active yet');
        }
        throw new UnauthorizedException(
          info?.message || 'Invalid or expired token',
        );
      }
    }
    return user as TUser;
  }
}
