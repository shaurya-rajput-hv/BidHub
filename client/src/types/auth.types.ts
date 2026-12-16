export interface User {
  id: string;
  name: string;
  email: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface LoginResponse {
  message: string;
  user: User;
}

export interface CurrentUserResponse {
  userId: string;
  email?: string;
}

export interface LogoutResponse {
  message: string;
}

export interface AuthenticatedUser {
  id: string;
  name?: string;
  email?: string;
}
