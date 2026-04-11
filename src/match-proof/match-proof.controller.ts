import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  UseGuards,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiConsumes } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { MatchProofService } from './match-proof.service';
import { ProofType } from '@prisma/client';
import { response } from '../common/utils/response.util';

@ApiTags('Match Proofs')
@Controller('match-proofs')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('JWT-auth')
export class MatchProofController {
  constructor(private readonly matchProofService: MatchProofService) {}

  @Post(':matchRoomId/submit')
  @UseInterceptors(FileInterceptor('file'))
  @ApiOperation({ summary: 'Submit proof for a match' })
  @ApiConsumes('multipart/form-data')
  async submitProof(
    @CurrentUser() user: { id: string },
    @Param('matchRoomId') matchRoomId: string,
    @Body('proofType') proofType: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) {
      throw new Error('File is required');
    }

    const validTypes: ProofType[] = [ProofType.SCREENSHOT, ProofType.VIDEO, ProofType.STREAM];
    const pt = proofType?.toUpperCase() as ProofType;
    if (!validTypes.includes(pt)) {
      throw new Error(`Invalid proof type. Must be one of: ${validTypes.join(', ')}`);
    }

    const result = await this.matchProofService.submitProof(
      matchRoomId,
      user.id,
      pt,
      file,
    );
    return response(result, 'Proof submitted');
  }

  @Post(':matchRoomId/submit-replay-proof')
  @ApiOperation({ summary: 'Submit Twitch VOD / YouTube archive URL as stream proof' })
  async submitReplayProof(
    @CurrentUser() user: { id: string },
    @Param('matchRoomId') matchRoomId: string,
  ) {
    const result = await this.matchProofService.submitReplayAsProof(
      matchRoomId,
      user.id,
    );
    return response(result, 'Replay proof submitted');
  }

  @Get(':matchRoomId')
  @ApiOperation({ summary: 'Get all proofs for a match room' })
  async getProofs(@Param('matchRoomId') matchRoomId: string) {
    const proofs = await this.matchProofService.getProofsForRoom(matchRoomId);
    return response(proofs, 'Proofs retrieved');
  }
}
