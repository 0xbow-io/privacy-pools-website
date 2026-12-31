'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import { useModal } from '~/hooks';
import { ModalType } from '~/types';
import { V2_MOVE_ENABLED } from '~/utils/v2Move';

// Loaded when it is used, so no other page carries it. The v2 SDK loads later still, with the account.
export const MovePage = dynamic(() => import('./MovePage').then((mod) => mod.MovePage), { ssr: false });
const Resume = dynamic(() => import('./MoveResume').then((mod) => mod.MoveResume), { ssr: false });
const Modal = dynamic(() => import('./MoveModal').then((mod) => mod.MoveModal), { ssr: false });

/** On every page: watches a withdrawal that was sent, and leads back to a move that is not finished. */
export const MoveResume = () => (V2_MOVE_ENABLED ? <Resume /> : null);

/** The move itself, from "My Pools" and from the bar. It stays once opened: it may still be at work. */
export const MoveModal = () => {
  const { modalOpen } = useModal();
  const [used, setUsed] = useState(false);
  const isOpen = modalOpen === ModalType.MOVE_TO_V2;
  if (isOpen && !used) setUsed(true);
  return V2_MOVE_ENABLED && used ? <Modal /> : null;
};
