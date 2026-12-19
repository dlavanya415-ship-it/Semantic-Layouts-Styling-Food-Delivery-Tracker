/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import './index.css';
import {bootstrapTracker} from './tracker/app.ts';

const root = document.getElementById('root');
if (root) {
  void bootstrapTracker(root);
}
