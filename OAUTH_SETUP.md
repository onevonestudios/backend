# OAuth Authentication Setup Guide

This guide explains how to set up OAuth authentication for Twitch, Discord, and EA accounts.

## Overview

The backend supports OAuth login/registration through three providers:
- **Twitch** - For Twitch account authentication
- **Discord** - For Discord account authentication  
- **EA** - For Electronic Arts account authentication

## Environment Variables

Add the following to your `.env` file:

```env
# Frontend URL (for OAuth redirects after authentication)
FRONTEND_URL=http://localhost:3001

# Twitch OAuth
TWITCH_CLIENT_ID=your_twitch_client_id
TWITCH_CLIENT_SECRET=your_twitch_client_secret
TWITCH_REDIRECT_URI=http://localhost:3000/api/v1/auth/twitch/callback

# Discord OAuth
DISCORD_CLIENT_ID=your_discord_client_id
DISCORD_CLIENT_SECRET=your_discord_client_secret
DISCORD_REDIRECT_URI=http://localhost:3000/api/v1/auth/discord/callback

# EA OAuth
EA_CLIENT_ID=your_ea_client_id
EA_CLIENT_SECRET=your_ea_client_secret
EA_REDIRECT_URI=http://localhost:3000/api/v1/auth/ea/callback

# PSN OAuth
PSN_CLIENT_ID=your_psn_client_id
PSN_CLIENT_SECRET=your_psn_client_secret
PSN_REDIRECT_URI=http://localhost:3000/api/v1/auth/psn/callback
```

**Important**: The `*_REDIRECT_URI` values must point to the **backend** callback endpoints and must match exactly what you configure in each provider's developer console.

## Provider Setup Instructions

### Twitch OAuth Setup

1. **Create a Twitch Developer Account**
   - Go to https://dev.twitch.tv/console/apps
   - Sign in with your Twitch account

2. **Register Your Application**
   - Click "Register Your Application"
   - Fill in:
     - **Name**: Your application name (e.g., "oneVoneStudios")
     - **OAuth Redirect URLs**: `http://localhost:3000/api/v1/auth/twitch/callback` (development)
     - For production: `https://your-api-domain.com/api/v1/auth/twitch/callback`
     - **Category**: Choose appropriate category
   - Click "Create"

3. **Get Credentials**
   - Copy the **Client ID**
   - Click "New Secret" to generate a **Client Secret**
   - Add these to your `.env` file along with `TWITCH_REDIRECT_URI`

4. **Scopes Used**
   - `user:read:email` - To access user email

**Important**: The redirect URL in Twitch Developer Console must exactly match the `TWITCH_REDIRECT_URI` in your `.env` file.

### Discord OAuth Setup

1. **Create a Discord Application**
   - Go to https://discord.com/developers/applications
   - Click "New Application"
   - Enter application name and click "Create"

2. **Configure OAuth2**
   - Go to "OAuth2" → "General"
   - Add Redirect URL: `http://localhost:3000/api/v1/auth/discord/callback` (development)
   - For production: `https://your-api-domain.com/api/v1/auth/discord/callback`
   - Copy the **Client ID**
   - Click "Reset Secret" to generate a **Client Secret**
   - Add these to your `.env` file along with `DISCORD_REDIRECT_URI`

3. **Scopes Used**
   - `identify` - Basic user information
   - `email` - User email address

**Important**: The redirect URL in Discord Developer Portal must exactly match the `DISCORD_REDIRECT_URI` in your `.env` file.

### EA OAuth Setup

**Note**: EA uses Epic Games OAuth infrastructure. You may need to register through Epic Games Developer Portal.

1. **Create an Epic Games Developer Account**
   - Go to https://dev.epicgames.com/
   - Sign up or log in

2. **Register Your Application**
   - Navigate to the Developer Portal
   - Create a new product/application
   - Configure OAuth settings:
     - **Redirect URI**: `http://localhost:3001/auth/ea/callback`
   - Copy the **Client ID** and **Client Secret**
   - Add these to your `.env` file

3. **Scopes Used**
   - `basic.identity` - Basic user identity
   - `basic.profile` - User profile information

**Important**: EA OAuth endpoints may vary. The implementation uses:
- Authorization: `https://www.ea.com/connect/authorize`
- Token: `https://api.origin.com/auth/oauth2/token`
- User Info: `https://api.origin.com/users/me`

You may need to adjust these endpoints based on EA's current API documentation.

## API Endpoints

### Initiate OAuth Flow

- **Twitch**: `GET /auth/twitch?redirect=<optional_frontend_url>`
- **Discord**: `GET /auth/discord?redirect=<optional_frontend_url>`
- **EA**: `GET /auth/ea?redirect=<optional_frontend_url>`

These endpoints redirect users to the provider's authorization page.

### OAuth Callbacks

- **Twitch**: `GET /auth/twitch/callback?code=<code>&state=<state>`
- **Discord**: `GET /auth/discord/callback?code=<code>&state=<state>`
- **EA**: `GET /auth/ea/callback?code=<code>&state=<state>`

These endpoints handle the OAuth callback and:
1. Exchange authorization code for access token
2. Fetch user information from provider
3. Create or update user account
4. Generate JWT tokens
5. Redirect to frontend with tokens

## Frontend Integration

### Redirect Flow

1. User clicks "Sign in with Discord/Twitch/etc." on frontend
2. Frontend redirects to: `GET /api/v1/auth/{provider}?redirect=<frontend_callback_url>`
3. Backend redirects to provider's authorization page with `redirect_uri` pointing to backend callback
4. User authorizes on provider's site
5. Provider redirects to backend callback: `GET /api/v1/auth/{provider}/callback?code=<auth_code>`
6. Backend exchanges code for tokens, creates/updates user, generates JWT
7. Backend redirects to frontend: `<frontend_callback_url>?token=<jwt>&refreshToken=<refresh_token>`
8. Frontend callback page stores tokens and redirects to dashboard

### Frontend Components

The frontend includes:
- `SocialAuthButtons` component - renders OAuth provider buttons
- `/auth/callback` page - handles OAuth callback with tokens

### Example Frontend Code

```typescript
// SocialAuthButtons component handles OAuth initiation
const handleSocialAuth = (authPath: string) => {
  const callbackUrl = `${window.location.origin}/auth/callback`;
  const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000';
  window.location.href = `${apiUrl}/api/v1${authPath}?redirect=${encodeURIComponent(callbackUrl)}`;
};

// /auth/callback page handles the response
const token = searchParams.get('token');
const refreshToken = searchParams.get('refreshToken');
const error = searchParams.get('error');

if (error) {
  // Handle error
  toast.error('Authentication Failed', { description: error });
} else if (token) {
  // Store tokens using useAuth hook
  setTokens(token, refreshToken);
  router.push('/dashboard');
}
```

## Database Schema

OAuth accounts are stored in the `OAuthAccount` table with:
- `provider`: TWITCH, DISCORD, or EA
- `providerId`: User ID from the provider
- `email`, `username`, `displayName`, `avatarUrl`: User information
- `accessToken`, `refreshToken`: OAuth tokens (encrypted in production)
- Linked to `User` table

## Security Considerations

1. **State Parameter**: Implement CSRF protection using state parameter (currently simplified)
2. **Token Storage**: OAuth tokens are stored in database - encrypt them in production
3. **HTTPS**: Always use HTTPS in production for OAuth redirects
4. **Secrets**: Never expose Client Secrets in client-side code
5. **Token Expiration**: Handle token refresh for long-lived sessions

## Testing

1. Start the backend server
2. Navigate to `http://localhost:3000/auth/twitch` (or discord/ea)
3. Complete OAuth flow
4. Verify user is created/updated in database
5. Verify JWT tokens are returned

## Troubleshooting

### Common Issues

1. **"OAuth is not configured"**
   - Check that environment variables are set correctly
   - Restart the server after adding env vars

2. **"Invalid redirect URI"**
   - Ensure redirect URI in provider settings matches exactly
   - Check for trailing slashes and protocol (http vs https)

3. **"Failed to fetch user information"**
   - Verify scopes are correctly requested
   - Check provider API documentation for changes

4. **EA OAuth not working**
   - EA OAuth endpoints may have changed
   - Check EA/Epic Games developer documentation
   - May need to use Epic Games OAuth instead

## Production Deployment

1. Update redirect URIs to production URLs
2. Use HTTPS for all OAuth flows
3. Encrypt OAuth tokens in database
4. Implement proper state parameter validation
5. Set up token refresh mechanisms
6. Monitor OAuth callback endpoints for errors

