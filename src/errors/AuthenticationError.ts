import { APIError } from './APIError';

/**
 * 认证错误
 */
export class AuthenticationError extends APIError {
  constructor(message: string = 'Authentication failed', statusCode: 401 | 403 = 401) {
    super(message, statusCode);
    this.name = 'AuthenticationError';
    Object.setPrototypeOf(this, AuthenticationError.prototype);
  }
}
