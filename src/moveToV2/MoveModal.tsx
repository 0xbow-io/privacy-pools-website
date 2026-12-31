'use client';

import { useState } from 'react';
import { Button, Stack } from '@mui/material';
import { BaseModal } from '~/components/BaseModal';
import { useModal } from '~/hooks';
import { ModalType } from '~/types';
import { MoveFlow } from './MovePage';
import { Notice } from './MoveParts';
import { useLive } from './live';

/**
 * The same move as on the page, over whatever page is open. Closing it while a move is on its way only
 * hides it: the move goes on, and the bar (MoveResume) opens it again as it was.
 */
export const MoveModal = () => {
  const { modalOpen, closeModal } = useModal();
  const live = useLive();
  const [asking, setAsking] = useState(false);
  const isOpen = modalOpen === ModalType.MOVE_TO_V2;
  // Only while it still holds: what was being sent may be done by the time the user answers.
  const asks = asking && isOpen && !!live?.busy;
  if (asking && !asks) setAsking(false);

  return (
    <BaseModal
      type={ModalType.MOVE_TO_V2}
      size='medium'
      dataTest='move-modal'
      keepMounted={!!live?.working}
      onClose={() => (live?.busy ? setAsking(true) : closeModal())}
      top={
        asks && (
          <Stack width='100%' gap='0.8rem' padding='4.8rem 1.6rem 1.6rem' data-testid='move-close-ask'>
            <Notice severity='warning'>
              Your move is being made. If you close this it goes on, and your wallet may still ask you. The bar at the
              bottom brings it back. Keep this site open.
            </Notice>
            <Stack direction='row' gap='0.8rem'>
              <Button fullWidth variant='contained' onClick={() => setAsking(false)} data-testid='move-close-stay'>
                Stay
              </Button>
              <Button fullWidth variant='outlined' onClick={closeModal} data-testid='move-close-anyway'>
                Close
              </Button>
            </Stack>
          </Stack>
        )
      }
    >
      <MoveFlow inModal />
    </BaseModal>
  );
};
