import { notFound } from 'next/navigation';
import { AdvancedViewContainer } from '~/components';
import { MovePage } from '~/moveToV2';
import { V2_MOVE_ENABLED } from '~/utils/v2Move';

const MoveToV2Page = () => {
  if (!V2_MOVE_ENABLED) notFound();
  return (
    <AdvancedViewContainer>
      <MovePage />
    </AdvancedViewContainer>
  );
};

export default MoveToV2Page;
