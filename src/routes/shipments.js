const express = require('express');
const controller = require('../controllers/shipmentController');
const search = require('../controllers/shipmentSearch');
const { authenticate, authorize } = require('../middleware/auth');
const router = express.Router();

router.use(authenticate);
router.post('/', authorize('sender'), controller.create);
router.get('/', authorize('sender', 'admin'), search.list);
router.get('/:id', authorize('sender', 'admin'), controller.getOne);

router.patch('/:id/cancel', authorize('sender', 'admin'), controller.cancel);
router.patch('/:id', authorize('sender', 'admin'), controller.update);

router.patch('/:id/assign', authorize('admin'), controller.assign);
module.exports = router;
