import { ApiResponse } from '../interfaces/api-response.interface';

/**
 * Formats service response into standardized API response format.
 *
 * @template T
 * @param {T} data - Response data from service
 * @param {string} message - Success message
 * @returns {ApiResponse<T>} Formatted API response
 */
export function response<T>(data: T, message: string): ApiResponse<T> {
  return {
    status: true,
    message,
    data: data ?? null,
  };
}
