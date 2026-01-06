/**
 * Standardized API Response Interface
 * 
 * All API endpoints should return responses in this format for consistency.
 * 
 * @template T - The type of data being returned
 */
export interface ApiResponse<T = any> {
  /** Indicates whether the operation was successful */
  status: boolean;
  /** Human-readable message describing the result */
  message: string;
  /** The response data (can be null for operations that don't return data) */
  data: T | null;
}
